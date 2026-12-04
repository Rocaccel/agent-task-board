// Package desktop — rendered connect screen shown before the board.

package desktop

import "strings"

// ConnectHTML returns the in-window page that lets the user pick the board
// address. Placeholders are filled by the caller.
func ConnectHTML(localURL, localLabel, lastAddress, startupError string) string {
	return strings.NewReplacer(
		"{{LOCAL_URL}}", localURL,
		"{{LOCAL_LABEL}}", localLabel,
		"{{LAST_ADDRESS}}", lastAddress,
		"{{ERROR}}", startupError,
	).Replace(connectPage)
}

const connectPage = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Task Board — подключение</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: #0f172a; color: #e2e8f0; display: flex; height: 100vh; align-items: center; justify-content: center; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 32px; width: min(460px, 92vw); box-shadow: 0 20px 40px -10px rgba(0,0,0,0.5); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p.sub { margin: 0 0 24px; font-size: 14px; color: #94a3b8; }
  .row { margin-bottom: 16px; display: flex; flex-direction: column; gap: 8px; }
  label { font-size: 13px; color: #cbd5e1; }
  input[type="text"] { width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #e2e8f0; font-size: 14px; }
  input[type="text"]:focus { outline: none; border-color: #38bdf8; }
  .actions { display: flex; gap: 10px; margin-top: 8px; }
  button { flex: 1; padding: 10px 14px; border-radius: 8px; border: 1px transparent; background: #38bdf8; color: #0f172a; font-weight: 600; font-size: 14px; cursor: pointer; }
  button:hover { background: #7dd3fc; }
  button:disabled { opacity: 0.55; cursor: not-allowed; background: #475569; color: #94a3b8; }
  button.secondary { background: #334155; color: #e2e8f0; border-color: #475569; }
  button.secondary:hover { background: #3f4f66; }
  .local-group { border: 1px solid #334155; border-radius: 10px; padding: 16px; margin-bottom: 20px; background: #0f172a; }
  .local-group h2 { margin: 0 0 12px; font-size: 15px; color: #f1f5f9; }
  .error { margin-top: 16px; color: #f87171; font-size: 13px; min-height: 18px; }
  .spinner { display: none; width: 28px; height: 28px; border: 3px solid #475569; border-top-color: #38bdf8; border-radius: 50%; animation: spin 0.8s linear infinite; margin: 12px auto 0; }
  .status { display: none; margin-top: 10px; font-size: 13px; color: #94a3b8; text-align: center; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
</head>
<body>
<div class="card">
  <h1>Task Board</h1>
  <p class="sub">Выберите, какую доску открыть.</p>

  <div class="local-group">
    <h2>Этот компьютер</h2>
    <p style="margin:0 0 10px; font-size:13px; color:#94a3b8;">{{LOCAL_URL}}</p>
    <div class="actions">
      <button type="button" class="secondary" id="btn-local">{{LOCAL_LABEL}}</button>
    </div>
  </div>

  <div class="row">
    <label for="address">Удалённый адрес</label>
    <input id="address" type="text" placeholder="192.168.1.5:3000" value="{{LAST_ADDRESS}}">
    <div class="actions">
      <button type="button" id="btn-remote">Подключиться</button>
    </div>
  </div>

  <div id="error" class="error">{{ERROR}}</div>
  <div id="spinner" class="spinner"></div>
  <div id="status" class="status">Подключение…</div>
</div>
<script>
  const localBtn = document.getElementById('btn-local');
  const remoteBtn = document.getElementById('btn-remote');
  const address = document.getElementById('address');
  const error = document.getElementById('error');
  const spinner = document.getElementById('spinner');
  const status = document.getElementById('status');

  function setLoading(loading) {
    localBtn.disabled = loading;
    remoteBtn.disabled = loading;
    spinner.style.display = loading ? '' : 'none';
    status.style.display = loading ? '' : 'none';
    error.textContent = '';
  }

  localBtn.addEventListener('click', async () => {
    setLoading(true);
    try {
      const url = await window.connectLocal();
      window.location.href = url;
    } catch (e) {
      error.textContent = String(e.message || e);
    } finally {
      setLoading(false);
    }
  });

  remoteBtn.addEventListener('click', async () => {
    setLoading(true);
    try {
      const url = await window.connectRemote(address.value.trim());
      window.location.href = url;
    } catch (e) {
      error.textContent = String(e.message || e);
    } finally {
      setLoading(false);
    }
  });

  address.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') remoteBtn.click();
  });
</script>
</body>
</html>`
