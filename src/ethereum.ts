import {
  createPublicClient,
  decodeFunctionData,
  erc20Abi,
  formatGwei,
  http,
  parseTransaction,
  recoverTransactionAddress,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Address,
  type Hex,
  type PublicClient,
  type TransactionSerialized,
} from "viem";
import { mainnet } from "viem/chains";

export interface Env {
  RPC_URL: string;
  ETHERSCAN_API_KEY: string;
  REFRESH_SECONDS?: string;
}

const ETH_TRANSFER_GAS = 21_000;
const USDT_TRANSFER_GAS = 65_000;

const KNOWN_TOKENS: Record<string, { symbol: string; decimals: number; name: string }> = {
  "0xdac17f958d2ee523a2206206994597c13d831ec7": { symbol: "USDT", decimals: 6, name: "Tether USD" },
  "0x68749665ff8d2d112fa859aa293f07a622782f38": { symbol: "XAUT", decimals: 6, name: "Tether Gold" },
  "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": { symbol: "USDC", decimals: 6, name: "USD Coin" },
  "0x6b175474e89094c44da98b954eedeac495271d0f": { symbol: "DAI", decimals: 18, name: "Dai" },
  "0x4c9edd5852cd905f086c759e8383e09bff1e68b3": { symbol: "USDe", decimals: 18, name: "Ethena USDe" },
  "0x6c3ea9036406852006290770bedfcaba0e23a0e8": { symbol: "PYUSD", decimals: 6, name: "PayPal USD" },
  "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": { symbol: "WETH", decimals: 18, name: "Wrapped Ether" },
  "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599": { symbol: "WBTC", decimals: 8, name: "Wrapped Bitcoin" },
};

export function clientFor(env: Env): PublicClient {
  return createPublicClient({
    chain: mainnet,
    transport: http(env.RPC_URL),
  });
}

async function etherscan<T>(env: Env, query: string): Promise<T> {
  const url = `https://api.etherscan.io/v2/api?chainid=1&${query}&apikey=${encodeURIComponent(env.ETHERSCAN_API_KEY)}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) {
    throw new Error(`Etherscan request failed (${response.status}).`);
  }
  const body = await response.json() as { status?: string; message?: string; result?: T | string };
  if (body.status !== "1" || body.result == null || typeof body.result === "string") {
    const detail = typeof body.result === "string" && body.result ? body.result : body.message;
    throw new Error(detail || "Etherscan request failed.");
  }
  return body.result;
}

export async function getNetworkStatus(env: Env, address?: Address) {
  const client = clientFor(env);
  const [gas, price, nonce] = await Promise.all([
    etherscan<{
      LastBlock: string;
      SafeGasPrice: string;
      ProposeGasPrice: string;
      FastGasPrice: string;
      suggestBaseFee: string;
    }>(env, "module=gastracker&action=gasoracle"),
    etherscan<{ ethusd: string }>(env, "module=stats&action=ethprice"),
    address ? client.getTransactionCount({ address, blockTag: "pending" }) : Promise.resolve(null),
  ]);

  const ethPriceUsd = Number(price.ethusd);
  const average = gas.ProposeGasPrice;
  return {
    address: address ?? null,
    nonce,
    block: gas.LastBlock,
    gas: {
      low: gas.SafeGasPrice,
      average,
      high: gas.FastGasPrice,
      baseFee: gas.suggestBaseFee,
    },
    ethPriceUsd,
    transfers: {
      eth: feeQuote(average, ETH_TRANSFER_GAS, ethPriceUsd),
      usdt: feeQuote(average, USDT_TRANSFER_GAS, ethPriceUsd),
    },
  };
}

function feeQuote(gwei: string, gas: number, ethPriceUsd: number) {
  const eth = (Number(gwei) * gas) / 1e9;
  return {
    gas,
    eth: trimNumber(eth, 10),
    usd: eth * ethPriceUsd,
    usdText: formatUsd(eth * ethPriceUsd),
  };
}

export async function decodeRawTransaction(env: Env, raw: Hex, enteredAddress?: Address) {
  const tx = parseTransaction(raw);
  if (tx.gas == null || tx.nonce == null) {
    throw new Error("The transaction has no gas limit or nonce.");
  }
  const from = await recoverTransactionAddress({
    serializedTransaction: raw as TransactionSerialized,
  });
  const client = clientFor(env);
  const warnings: string[] = [];
  let risky = false;

  if (tx.chainId == null) {
    warnings.push("This transaction has no chain ID and can be replayed on other chains.");
    risky = true;
  } else if (tx.chainId !== 1) {
    warnings.push(`This transaction is not for Ethereum mainnet. Chain ID is ${tx.chainId.toString()}.`);
    risky = true;
  }

  const signerMatches = enteredAddress ? from.toLowerCase() === enteredAddress.toLowerCase() : null;
  if (signerMatches === false) {
    warnings.push("The signer does not match the wallet address you entered.");
    risky = true;
  }

  let pendingNonce: number | null = null;
  if (enteredAddress) {
    pendingNonce = await client.getTransactionCount({ address: enteredAddress, blockTag: "pending" });
    if (pendingNonce !== tx.nonce) {
      warnings.push(`Transaction nonce is ${tx.nonce.toString()}, but the pending nonce is ${pendingNonce}.`);
      risky = true;
    }
  }

  const feePerGas = tx.gasPrice ?? tx.maxFeePerGas ?? 0n;
  const maxCost = tx.gas * feePerGas;
  const ethPrice = await etherscan<{ ethusd: string }>(env, "module=stats&action=ethprice").catch(() => null);
  const ethPriceUsd = ethPrice ? Number(ethPrice.ethusd) : null;
  const maxCostEth = Number(formatEtherWei(maxCost));
  const maxCostUsd = ethPriceUsd == null ? null : maxCostEth * ethPriceUsd;

  let ethBalance: bigint | null = null;
  try {
    ethBalance = await balanceWei(client, from);
  } catch {
    warnings.push("ETH balance could not be read.");
  }
  const ethNeeded = (tx.value ?? 0n) + maxCost;
  const ethInsufficient = ethBalance != null && ethBalance < ethNeeded;
  if (ethInsufficient && ethBalance != null) {
    warnings.push(`ETH balance is short by ${formatAmount(ethNeeded - ethBalance, 18)} ETH for the value plus max gas.`);
    risky = true;
  }

  try {
    const gas = await etherscan<{ suggestBaseFee: string }>(env, "module=gastracker&action=gasoracle");
    const baseFeeWei = gweiToWei(gas.suggestBaseFee);
    if (feePerGas < baseFeeWei) {
      warnings.push("The max fee is below the current base fee, so the transaction may not be included.");
      risky = true;
    }
  } catch {
    // The oracle value is only a warning. Decoding itself already succeeded.
  }

  const data = tx.data ?? "0x";
  const token = await readTokenAction(client, tx.to ?? undefined, data, from);
  if (token && !token.known) {
    warnings.push("This contract is not in the known token list. Confirm the contract before sending.");
  }
  if (token?.hasExtraData) {
    warnings.push("Calldata is longer than a standard call, so review it carefully.");
  }
  if (token?.insufficient) {
    warnings.push(`${token.symbol} balance is short by ${token.shortText}.`);
    risky = true;
  }

  const extra = tx as {
    accessList?: readonly unknown[];
    blobVersionedHashes?: readonly unknown[];
    maxFeePerBlobGas?: bigint;
    authorizationList?: readonly { address: Address }[];
  };

  return {
    type: tx.type ?? "legacy",
    from,
    signerMatches,
    to: tx.to ?? null,
    nonce: tx.nonce.toString(),
    pendingNonce,
    chainId: tx.chainId?.toString() ?? null,
    valueEth: formatAmount(tx.value ?? 0n, 18),
    data: data === "0x" ? null : { selector: data.slice(0, 10), byteCount: (data.length - 2) / 2 },
    gasLimit: tx.gas.toString(),
    gasPriceGwei: tx.gasPrice == null ? null : formatGwei(tx.gasPrice),
    maxFeeGwei: tx.maxFeePerGas == null ? null : formatGwei(tx.maxFeePerGas),
    maxPriorityGwei: tx.maxPriorityFeePerGas == null ? null : formatGwei(tx.maxPriorityFeePerGas),
    maxCostGwei: formatAmount(maxCost, 9),
    maxCostEth: formatAmount(maxCost, 18),
    maxCostUsd,
    maxCostUsdText: maxCostUsd == null ? null : formatUsd(maxCostUsd),
    ethBalanceEth: ethBalance == null ? null : formatAmount(ethBalance, 18),
    ethInsufficient,
    accessListCount: extra.accessList?.length ?? null,
    blobCount: extra.blobVersionedHashes?.length ?? null,
    maxBlobFeeGwei: extra.maxFeePerBlobGas == null ? null : formatGwei(extra.maxFeePerBlobGas),
    delegations: extra.authorizationList?.map((item) => item.address) ?? [],
    token,
    warnings,
    risky,
  };
}

async function readTokenAction(client: PublicClient, to: Address | undefined, data: Hex | undefined, signer: Address) {
  if (!to || !data || data === "0x") return null;
  let decoded: { functionName: string; args: readonly unknown[] };
  try {
    const result = decodeFunctionData({ abi: erc20Abi, data });
    decoded = { functionName: result.functionName, args: result.args ?? [] };
  } catch {
    return null;
  }

  const action = decoded.functionName;
  if (action !== "transfer" && action !== "transferFrom" && action !== "approve") return null;

  const token = await tokenInfo(client, to);
  let recipient: Address | null = null;
  let source: Address | null = null;
  let spender: Address | null = null;
  let amount = 0n;

  if (action === "transfer") {
    recipient = decoded.args[0] as Address;
    amount = decoded.args[1] as bigint;
  } else if (action === "approve") {
    spender = decoded.args[0] as Address;
    amount = decoded.args[1] as bigint;
  } else {
    source = decoded.args[0] as Address;
    recipient = decoded.args[1] as Address;
    amount = decoded.args[2] as bigint;
  }

  const holder = action === "transferFrom" ? source : signer;
  let balance: bigint | null = null;
    if (holder) {
    try {
      balance = await tokenBalance(client, to, holder);
    } catch {
      balance = null;
    }
  }

  const spends = action === "transfer" || action === "transferFrom";
  const insufficient = spends && balance != null && balance < amount;
  const amountText = token.decimals == null ? `${amount.toString()} raw units` : `${formatAmount(amount, token.decimals)} ${token.symbol}`;
  const balanceText = balance == null || token.decimals == null ? null : `${formatAmount(balance, token.decimals)} ${token.symbol}`;
  const shortText = insufficient && token.decimals != null ? `${formatAmount(amount - (balance ?? 0n), token.decimals)} ${token.symbol}` : null;
  const expectedBytes = action === "transferFrom" ? 100 : 68;

  return {
    action,
    contract: to,
    symbol: token.symbol,
    name: token.name,
    known: token.known,
    decimals: token.decimals,
    amount: amount.toString(),
    amountText,
    recipient,
    source,
    spender,
    balance: balance?.toString() ?? null,
    balanceText,
    insufficient,
    shortText,
    hasExtraData: (data.length - 2) / 2 > expectedBytes,
  };
}

const bytes32SymbolAbi = [
  {
    type: "function",
    name: "symbol",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "symbol", type: "bytes32" }],
  },
] as const;

async function tokenInfo(client: PublicClient, address: Address) {
  const known = KNOWN_TOKENS[address.toLowerCase()];
  if (known) return { ...known, known: true };

  let decimals: number | null = null;
  try {
    decimals = Number(await client.readContract({ address, abi: erc20Abi, functionName: "decimals" }));
  } catch {
    decimals = null;
  }

  let symbol = "TOKEN";
  try {
    const text = await client.readContract({ address, abi: erc20Abi, functionName: "symbol" });
    if (text) symbol = text;
  } catch {
    try {
      const raw = await client.readContract({ address, abi: bytes32SymbolAbi, functionName: "symbol" });
      const text = bytes32ToText(raw);
      if (text) symbol = text;
    } catch {
      symbol = "TOKEN";
    }
  }

  return { symbol, decimals, name: null as string | null, known: false };
}

async function balanceWei(client: PublicClient, address: Address): Promise<bigint> {
  try {
    return await client.getBalance({ address, blockTag: "pending" });
  } catch {
    return client.getBalance({ address, blockTag: "latest" });
  }
}

async function tokenBalance(client: PublicClient, token: Address, holder: Address): Promise<bigint> {
  try {
    return await client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [holder],
      blockTag: "pending",
    });
  } catch {
    return client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [holder],
      blockTag: "latest",
    });
  }
}

function bytes32ToText(value: Hex): string {
  const hex = value.slice(2).replace(/(00)+$/, "");
  if (hex.length % 2 !== 0) return "";
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return new TextDecoder().decode(bytes).replace(/\0/g, "").trim();
}

export async function broadcastRawTransaction(env: Env, raw: Hex) {
  const client = clientFor(env);
  const hash = await client.sendRawTransaction({ serializedTransaction: raw });
  return { hash, etherscan: `https://etherscan.io/tx/${hash}` };
}

export async function getBroadcastStatus(env: Env, hash: Hex) {
  const client = clientFor(env);
  let receipt: Awaited<ReturnType<PublicClient["getTransactionReceipt"]>> | null = null;
  try {
    receipt = await client.getTransactionReceipt({ hash });
  } catch (error) {
    if (!(error instanceof TransactionReceiptNotFoundError)) throw error;
  }

  if (receipt) {
    const latest = await client.getBlockNumber();
    const confirmations = Number(latest - receipt.blockNumber + 1n);
    return {
      hash,
      state: receipt.status === "success" ? "success" as const : "reverted" as const,
      blockNumber: Number(receipt.blockNumber),
      confirmations,
    };
  }

  let includedBlock: number | null = null;
  try {
    const tx = await client.getTransaction({ hash });
    includedBlock = tx.blockNumber == null ? null : Number(tx.blockNumber);
  } catch (error) {
    if (!(error instanceof TransactionNotFoundError)) throw error;
    return { hash, state: "unknown" as const, blockNumber: null, confirmations: null };
  }

  return { hash, state: "pending" as const, blockNumber: includedBlock, confirmations: null };
}

function gweiToWei(gwei: string): bigint {
  const [whole, fraction = ""] = gwei.split(".");
  const digits = (fraction + "000000000").slice(0, 9);
  return BigInt(whole || "0") * 1_000_000_000n + BigInt(digits);
}

function formatEtherWei(wei: bigint): string {
  return formatAmount(wei, 18);
}

export function formatAmount(value: bigint, decimals: number): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = absolute / base;
  const fraction = absolute % base;
  const wholeText = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (fraction === 0n) return `${negative ? "-" : ""}${wholeText}`;
  const fractionText = fraction.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${wholeText}.${fractionText}`;
}

function trimNumber(value: number, digits: number): string {
  return value.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
}

export function formatUsd(amount: number): string {
  const absolute = Math.abs(amount);
  if (absolute >= 1) return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (absolute >= 0.1) return `$${amount.toFixed(2)}`;
  return `$${amount.toFixed(4)}`;
}

export function isHexTransaction(value: string): value is Hex {
  return /^0x([0-9a-fA-F]{2})+$/.test(value);
}
