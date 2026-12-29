/** Tiny canvas chart for response-time series. No dependencies. */
export function drawResponseChart(
  canvas: HTMLCanvasElement,
  points: Array<{ checked_at: string; response_time_ms: number | null; status: boolean }>,
): void {
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 640;
  const height = 180;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.height = `${height}px`;
  const g = canvas.getContext("2d");
  if (!g) return;
  g.scale(dpr, dpr);
  g.clearRect(0, 0, width, height);

  const padL = 44;
  const padR = 12;
  const padT = 12;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const values = points.map((p) => p.response_time_ms ?? 0);
  const maxVal = Math.max(100, ...values) * 1.15;

  // grid
  g.strokeStyle = "rgba(148,163,184,0.15)";
  g.fillStyle = "rgba(148,163,184,0.8)";
  g.font = "11px system-ui, sans-serif";
  g.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const y = padT + (plotH * i) / 3;
    g.beginPath();
    g.moveTo(padL, y);
    g.lineTo(width - padR, y);
    g.stroke();
    const label = Math.round(maxVal * (1 - i / 3));
    g.fillText(`${label}ms`, 4, y + 4);
  }

  if (points.length < 2) {
    g.fillStyle = "rgba(148,163,184,0.9)";
    g.fillText("Sem dados suficientes ainda — aguarde os checks.", padL + 8, padT + 20);
    return;
  }

  const x = (i: number) => padL + (plotW * i) / (points.length - 1);
  const y = (v: number) => padT + plotH - (v / maxVal) * plotH;

  // area
  g.beginPath();
  g.moveTo(x(0), y(values[0] ?? 0));
  for (let i = 1; i < points.length; i++) g.lineTo(x(i), y(values[i] ?? 0));
  g.lineTo(x(points.length - 1), padT + plotH);
  g.lineTo(x(0), padT + plotH);
  g.closePath();
  g.fillStyle = "rgba(16,185,129,0.14)";
  g.fill();

  // line segments colored by status
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    g.beginPath();
    g.moveTo(x(i - 1), y(values[i - 1] ?? 0));
    g.lineTo(x(i), y(values[i] ?? 0));
    g.strokeStyle = p.status ? "#10b981" : "#ef4444";
    g.lineWidth = 1.8;
    g.stroke();
  }
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    g.beginPath();
    g.arc(x(i), y(values[i] ?? 0), p.status ? 1.6 : 3, 0, Math.PI * 2);
    g.fillStyle = p.status ? "#10b981" : "#ef4444";
    g.fill();
  }

  // x labels: first / middle / last
  g.fillStyle = "rgba(148,163,184,0.85)";
  const fmt = (iso: string) =>
    new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  g.fillText(fmt(points[0]!.checked_at), padL, height - 6);
  const mid = points[Math.floor(points.length / 2)]!;
  const midLabel = fmt(mid.checked_at);
  g.fillText(midLabel, padL + plotW / 2 - g.measureText(midLabel).width / 2, height - 6);
  const lastLabel = fmt(points[points.length - 1]!.checked_at);
  g.fillText(lastLabel, width - padR - g.measureText(lastLabel).width, height - 6);
}
