export function renderPage(refreshSeconds: number): string {
  const refreshText = refreshSeconds === 1 ? "every second" : `every ${refreshSeconds} seconds`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Ethereum Transaction Broadcaster</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; font-family: Segoe UI, Tahoma, sans-serif; background: #070b12; color: #e7eef8; }
    main { max-width: 820px; margin: 0 auto; padding: 28px 18px 64px; }
    h1 { font-size: 1.4rem; margin: 0 0 8px; color: #f4f8ff; }
    p.note { color: #8ea0b8; margin-top: 0; }
    label { display: block; margin: 18px 0 6px; }
    input, textarea { width: 100%; box-sizing: border-box; border: 1px solid #243044; background: #0c1422; color: inherit; border-radius: 8px; padding: 10px 12px; font: inherit; }
    input:focus, textarea:focus { outline: 2px solid #3b82f6; border-color: #3b82f6; }
    textarea { min-height: 110px; resize: vertical; }
    button { border: 0; border-radius: 8px; padding: 10px 16px; font: inherit; cursor: pointer; background: #3b82f6; color: #f8fbff; }
    button:hover:not(:disabled) { background: #60a5fa; }
    button:disabled { opacity: .45; cursor: default; }
    button.ghost { background: transparent; color: #e7eef8; border: 1px solid #31465f; }
    button.ghost:hover:not(:disabled) { background: #162033; }
    section { margin-top: 22px; }
    .grid { display: grid; grid-template-columns: 168px minmax(0, 1fr); gap: 6px 12px; }
    .muted { color: #8ea0b8; }
    .ok { color: #7dd3fc; }
    .bad { color: #fca5a5; }
    .warn { color: #fcd34d; }
    .tx-status { display: flex; align-items: flex-start; gap: 8px; margin-top: 8px; max-width: 100%; line-height: 1.4; }
    .tx-status span:last-child { min-width: 0; overflow-wrap: anywhere; }
    .dot { width: 8px; height: 8px; margin-top: calc((1.4em - 8px) / 2); border-radius: 50%; background: currentColor; flex: none; }
    .dot.live { animation: pulse 1s ease-in-out infinite; }
    @keyframes pulse { 50% { opacity: .3; } }
    .card { background: #0e1624; border: 1px solid #243044; border-radius: 12px; padding: 14px 16px; max-width: 100%; min-width: 0; overflow-wrap: anywhere; }
    #result { margin: 12px 0 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }
    .tx-link { display: flex; align-items: flex-start; gap: 8px; margin-top: 6px; max-width: 100%; }
    .tx-link a { min-width: 0; margin-top: 2px; overflow-wrap: anywhere; word-break: break-all; }
    button.copy { flex: none; width: 28px; height: 28px; padding: 0; display: grid; place-items: center; border-radius: 6px; background: transparent; color: #93c5fd; border: 1px solid #31465f; }
    button.copy:hover:not(:disabled) { background: #162033; color: #dbeafe; }
    button.copy.done { color: #7dd3fc; border-color: #7dd3fc; }
    a { color: #93c5fd; }
    ul { margin: 8px 0 0; padding-inline-start: 18px; }
    .dialog { position: fixed; inset: 0; z-index: 20; display: grid; place-items: center; padding: 18px; background: rgba(4, 8, 16, .72); }
    .dialog[hidden] { display: none; }
    .dialog-card { width: min(440px, 100%); background: #0e1624; border: 1px solid #31465f; border-radius: 14px; padding: 18px 18px 16px; box-shadow: 0 18px 50px rgba(0, 0, 0, .45); }
    .dialog-card h2 { margin: 0 0 8px; font-size: 1.15rem; }
    .dialog-card p { margin: 0; color: #c5d4e8; }
    .dialog-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
  </style>
</head>
<body>
  <main>
    <h1>Ethereum Transaction Broadcaster</h1>
    <p class="note">Nonce and gas refresh ${refreshText}. Sending asks for confirmation first.</p>
    <label for="address">Sender wallet address</label>
    <input id="address" spellcheck="false" placeholder="0x...">
    <section id="status" class="card">Enter a wallet address.</section>
    <label for="raw">Signed transaction</label>
    <textarea id="raw" spellcheck="false" placeholder="0x..."></textarea>
    <section id="decoded"></section>
  </main>
  <div id="dialog" class="dialog" hidden>
    <div class="dialog-card" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
      <h2 id="dialog-title">Send this transaction?</h2>
      <p id="dialog-text">Broadcast this signed transaction to Ethereum mainnet?</p>
      <div class="dialog-actions">
        <button id="dialog-cancel" class="ghost" type="button">Cancel</button>
        <button id="dialog-confirm" type="button">Send transaction</button>
      </div>
    </div>
  </div>
  <script>
    const addressEl = document.querySelector('#address');
    const rawEl = document.querySelector('#raw');
    const statusEl = document.querySelector('#status');
    const decodedEl = document.querySelector('#decoded');
    const refreshMs = ${refreshSeconds * 1000};
    let timer = 0;
    let reviewTimer = 0;
    let reviewSeq = 0;
    let trackTimer = 0;
    let trackSeq = 0;

    function esc(value) {
      return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }

    function line(label, value, cls) {
      return '<div class="muted">' + esc(label) + '</div><div class="' + (cls || '') + '">' + esc(value) + '</div>';
    }

    function groupedInt(value) {
      const digits = String(value).replace(/,/g, '');
      let out = '';
      for (let i = 0; i < digits.length; i += 1) {
        if (i > 0 && (digits.length - i) % 3 === 0) out += ',';
        out += digits[i];
      }
      return out;
    }

    function costText(body) {
      const fee = body.gasPriceGwei != null ? body.gasPriceGwei : body.maxFeeGwei;
      const factors = fee != null && body.gasLimit != null
        ? groupedInt(body.gasLimit) + ' × ' + fee + ' gwei'
        : null;
      if (!factors && body.maxCostGwei == null && (body.maxCostEth == null || body.maxCostEth === '')) return 'unavailable';
      const raw = factors || (body.maxCostGwei != null ? body.maxCostGwei + ' gwei' : body.maxCostEth + ' ETH');
      const converted = [];
      if ((factors || body.maxCostGwei != null) && body.maxCostEth) converted.push(body.maxCostEth + ' ETH');
      if (body.maxCostUsdText) converted.push(body.maxCostUsdText);
      return raw + (converted.length ? ' (' + converted.join(', ') + ')' : '');
    }

    async function refresh() {
      const address = addressEl.value.trim();
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
        statusEl.textContent = 'Enter a full address to see the nonce and gas price.';
        return;
      }
      const response = await fetch('/api/status?address=' + address);
      const body = await response.json();
      if (!response.ok) {
        statusEl.textContent = body.error || 'Could not read the network status.';
        return;
      }
      statusEl.innerHTML = '<div class="grid">' +
        line('Pending nonce', body.nonce, 'ok') +
        line('Gas Low', body.gas.low + ' gwei') +
        line('Gas Average', body.gas.average + ' gwei') +
        line('Gas High', body.gas.high + ' gwei') +
        line('ETH price', body.ethPriceUsd ? ('$' + body.ethPriceUsd) : 'unavailable') +
        line('ETH transfer', body.transfers.eth.usdText || 'unavailable') +
        line('USDT transfer', body.transfers.usdt.usdText || 'unavailable') +
        '</div>';
    }

    addressEl.addEventListener('input', () => {
      clearInterval(timer);
      refresh();
      timer = setInterval(refresh, refreshMs);
      if (dialog.hidden && !document.querySelector('#result')?.textContent) scheduleReview();
    });

    rawEl.addEventListener('input', scheduleReview);

    function scheduleReview() {
      clearTimeout(reviewTimer);
      reviewTimer = setTimeout(review, 300);
    }

    function stopTracking() {
      clearInterval(trackTimer);
      trackTimer = 0;
      trackSeq += 1;
    }

    async function review() {
      stopTracking();
      const raw = rawEl.value.replace(/\s/g, '');
      if (!/^0x(?:[0-9a-fA-F]{2})+$/.test(raw)) {
        reviewSeq += 1;
        decodedEl.innerHTML = '';
        return;
      }
      const seq = ++reviewSeq;
      decodedEl.innerHTML = '<p>Reviewing...</p>';
      try {
        const response = await fetch('/api/decode', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ raw, address: addressEl.value.trim() })
        });
        const body = await response.json();
        if (seq !== reviewSeq) return;
        if (!response.ok) throw new Error(body.error || 'Could not review the transaction.');
        if (!addressEl.value.trim() && body.from) {
          addressEl.value = body.from;
          clearInterval(timer);
          refresh();
          timer = setInterval(refresh, refreshMs);
          scheduleReview();
          return;
        }
        decodedEl.innerHTML = renderDecoded(body);
        document.querySelector('#send').addEventListener('click', () => openDialog(body.risky));
      } catch (error) {
        if (seq !== reviewSeq) return;
        decodedEl.innerHTML = '<p class="bad">' + esc(error.message) + '</p>';
      }
    }

    function renderDecoded(body) {
      const warnings = (body.warnings || []).map((item) => '<li>' + esc(item) + '</li>').join('');
      let token = '';
      if (body.token) {
        token =
          line('Action', body.token.action) +
          line('Token', (body.token.symbol || '') + (body.token.name ? ' - ' + body.token.name : '')) +
          line('Amount', body.token.amountText || '') +
          line('Balance', body.token.balanceText || 'unavailable', body.token.insufficient ? 'bad' : 'ok') +
          line('Recipient', body.token.recipient || body.token.spender || '—');
      }
      const extra = [];
      if (body.data && !body.token) extra.push(line('Data', body.data.byteCount + ' bytes, selector ' + body.data.selector));
      if (body.accessListCount) extra.push(line('Access list', body.accessListCount + ' entries'));
      if (body.blobCount) extra.push(line('Blobs', body.blobCount));
      if (body.delegations && body.delegations.length) extra.push(line('Delegations', body.delegations.join(', ')));
      const toText = body.to
        ? (body.token ? body.to + ' (token contract, not the recipient)' : body.to)
        : 'contract creation';
      return '<div class="card"><div class="grid">' +
        line('From', body.from, body.signerMatches === false ? 'bad' : '') +
        line('To', toText, body.token || !body.to ? 'warn' : '') +
        line('Nonce', body.nonce + (body.pendingNonce == null ? '' : ' / pending ' + body.pendingNonce)) +
        line('Value', body.valueEth + ' ETH') +
        line('ETH balance', body.ethBalanceEth == null ? 'unavailable' : body.ethBalanceEth + ' ETH', body.ethInsufficient ? 'bad' : 'ok') +
        line('Max gas cost', costText(body)) +
        extra.join('') +
        token +
        '</div>' +
        (warnings ? '<ul class="' + (body.risky ? 'bad' : 'warn') + '">' + warnings + '</ul>' : '<p class="ok">No mismatch found.</p>') +
        '<p><button id="send" type="button">Send transaction</button></p>' +
        '<p id="result"></p></div>';
    }

    const dialog = document.querySelector('#dialog');
    const dialogText = document.querySelector('#dialog-text');
    const dialogConfirm = document.querySelector('#dialog-confirm');

    function openDialog(risky) {
      dialogText.textContent = risky
        ? 'This transaction has warnings. Broadcast it to Ethereum mainnet anyway?'
        : 'Broadcast this signed transaction to Ethereum mainnet?';
      dialog.hidden = false;
      dialogConfirm.focus();
    }

    function closeDialog() {
      dialog.hidden = true;
    }

    document.querySelector('#dialog-cancel').addEventListener('click', closeDialog);
    dialog.addEventListener('click', (event) => { if (event.target === dialog) closeDialog(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !dialog.hidden) closeDialog(); });
    dialogConfirm.addEventListener('click', () => broadcast());

    function shortError(message) {
      const details = String(message).match(/Details:\s*([\s\S]*?)\s+Version:/);
      return details ? details[1] : message;
    }

    async function broadcast() {
      const result = document.querySelector('#result');
      dialogConfirm.disabled = true;
      closeDialog();
      if (result) result.textContent = 'Sending...';
      try {
        const response = await fetch('/api/broadcast', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ raw: rawEl.value.replace(/\s/g, ''), confirm: 'BROADCAST' })
        });
        const body = await response.json();
        if (!result) return;
        if (!response.ok) {
          result.innerHTML = '<span class="bad">' + esc(shortError(body.error || 'Broadcast failed.')) + '</span>';
          return;
        }
        result.innerHTML = '<span class="ok">Broadcast sent.</span><div class="tx-link"><button type="button" class="copy" title="Copy transaction hash" aria-label="Copy transaction hash">' + copyIcon + '</button><a href="' + esc(body.etherscan) + '" target="_blank" rel="noopener noreferrer">' + esc(body.hash) + '</a></div>' +
          '<div id="tx-status" class="tx-status warn"><span class="dot live"></span><span>Pending…</span></div>';
        result.querySelector('.copy').addEventListener('click', () => copyHash(body.hash, result.querySelector('.copy')));
        trackTransaction(body.hash);
      } catch (error) {
        if (result) result.innerHTML = '<span class="bad">' + esc(error.message) + '</span>';
      } finally {
        dialogConfirm.disabled = false;
      }
    }

    const copiedIcon = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M9.2 16.6 4.8 12.2l1.4-1.4 3 3 8.2-8.2 1.4 1.4z"/></svg>';
    const copyIcon = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M9 3h6a2 2 0 0 1 2 2h1a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h1a2 2 0 0 1 2-2zm0 2v1h6V5H9zm-1 3v11h10V8H8z"/></svg>';

    async function copyHash(value, button) {
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        const area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      button.classList.add('done');
      button.innerHTML = copiedIcon;
      button.title = 'Copied';
      setTimeout(() => {
        if (!button.isConnected) return;
        button.classList.remove('done');
        button.innerHTML = copyIcon;
        button.title = 'Copy transaction hash';
      }, 1500);
    }

    function setTxStatus(cls, text, live) {
      const el = document.querySelector('#tx-status');
      if (!el) return;
      el.className = 'tx-status ' + cls;
      el.innerHTML = (live ? '<span class="dot live"></span>' : '<span class="dot"></span>') + '<span>' + esc(text) + '</span>';
    }

    function trackTransaction(hash) {
      stopTracking();
      const seq = trackSeq;
      let sawPending = false;

      async function tick() {
        if (seq !== trackSeq) return;
        try {
          const response = await fetch('/api/tx?hash=' + encodeURIComponent(hash));
          const body = await response.json();
          if (seq !== trackSeq || !document.querySelector('#tx-status')) return;
          if (!response.ok) {
            setTxStatus('bad', body.error || 'Could not read the transaction.', true);
            return;
          }
          if (body.state === 'success') {
            stopTracking();
            const count = body.confirmations;
            setTxStatus('ok', 'Confirmed in block ' + body.blockNumber + ' (' + count + ' confirmation' + (count === 1 ? '' : 's') + ').', false);
            return;
          }
          if (body.state === 'reverted') {
            stopTracking();
            setTxStatus('bad', 'Failed in block ' + body.blockNumber + '. The transaction reverted.', false);
            return;
          }
          if (body.state === 'pending') {
            sawPending = true;
            const text = body.blockNumber == null ? 'Pending…' : 'Included in block ' + body.blockNumber + '. Waiting for the receipt…';
            setTxStatus('warn', text, true);
            return;
          }
          setTxStatus('warn', sawPending
            ? 'No longer in the mempool. Still watching in case it is included.'
            : 'Waiting for the network…', true);
        } catch (error) {
          if (seq !== trackSeq) return;
          setTxStatus('bad', error.message, true);
        }
      }

      tick();
      trackTimer = setInterval(tick, refreshMs);
    }
  </script>
</body>
</html>`;
}
