// Hook de Claude Code para «Consolas de Claude». Lo invoca cada sesión lanzada
// desde la plataforma (ver hookSettings en server.mjs). Reenvía el evento
// al servidor local y, si este responde con una decisión, la imprime para Claude.
// Fuera de la plataforma (sin CONSOLAS_ID) no hace nada.
const { CONSOLAS_ID, CONSOLAS_TOKEN, CONSOLAS_PORT } = process.env;
const event = process.argv[2];

if (!CONSOLAS_ID || !CONSOLAS_TOKEN) process.exit(0);

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', async () => {
  let payload = {};
  try { payload = JSON.parse(input || '{}'); } catch {}
  try {
    const res = await fetch(`http://127.0.0.1:${CONSOLAS_PORT || 4600}/api/hook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-consolas-token': CONSOLAS_TOKEN },
      body: JSON.stringify({ event, consoleId: CONSOLAS_ID, payload }),
      signal: AbortSignal.timeout(5000),
    });
    const out = await res.json();
    // PreCompact recibe texto plano (instrucciones para el resumen); el resto, JSON.
    if (out?.text) process.stdout.write(out.text);
    else if (out && Object.keys(out).length) process.stdout.write(JSON.stringify(out));
  } catch {
    // Si la plataforma no responde, la sesión sigue normal.
  }
  process.exit(0);
});
