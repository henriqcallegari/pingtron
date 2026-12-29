/** Tiny canvas chart for response-time series. No dependencies. */
export function drawResponseChart(
  canvas: HTMLCanvasElement,
  points: Array<{ checked_at: string; response_time_ms: number | null; status: boolean }>,
): void {
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 640;
  const height = 190;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.height = `${height}px`;
  const g = canvas.getContext("2d");
  if (!g) return;
  g.scale(dpr, dpr);
  g.clearRect(0, 0, width, height);

  const padL = 48;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const values = points.map((p) => p.response_time_ms ?? 0);
  const maxVal = Math.max(100, ...values) * 1.15;

  // Grid
  g.strokeStyle = "rgba(148,163,184,0.10)";
  g.setLineDash([4, 5]);
  g.fillStyle = "rgba(139,154,180,0.85)";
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
  g.setLineDash([]);

  if (points.length < 2) {
    g.fillStyle = "rgba(139,154,180,0.9)";
    g.fillText("Sem dados suficientes ainda — aguarde os checks.", padL + 8, padT + 22);
    return;
  }

  const x = (i: number) => padL + (plotW * i) / (points.length - 1);
  const y = (v: number) => padT + plotH - (v / maxVal) * plotH;

  // Area gradient
  g.beginPath();
  g.moveTo(x(0), y(values[0] ?? 0));
  for (let i = 1; i < points.length; i++) g.lineTo(x(i), y(values[i] ?? 0));
  g.lineTo(x(points.length - 1), padT + plotH);
  g.lineTo(x(0), padT + plotH);
  g.closePath();
  const grad = g.createLinearGradient(0, padT, 0, padT + plotH);
  grad.addColorStop(0, "rgba(52,211,153,0.24)");
  grad.addColorStop(1, "rgba(52,211,153,0.01)");
  g.fillStyle = grad;
  g.fill();

  // Line segments colored by status
  g.lineJoin = "round";
  g.lineCap = "round";
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    g.beginPath();
    g.moveTo(x(i - 1), y(values[i - 1] ?? 0));
    g.lineTo(x(i), y(values[i] ?? 0));
    g.strokeStyle = p.status ? "#34d399" : "#fb7185";
    g.lineWidth = 2;
    g.shadowColor = p.status ? "rgba(52,211,153,0.45)" : "rgba(251,113,133,0.5)";
    g.shadowBlur = 8;
    g.stroke();
  }
  g.shadowBlur = 0;

  // Failure markers
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (p.status) continue;
    g.beginPath();
    g.arc(x(i), y(values[i] ?? 0), 3.5, 0, Math.PI * 2);
    g.fillStyle = "#fb7185";
    g.fill();
    g.beginPath();
    g.arc(x(i), y(values[i] ?? 0), 6.5, 0, Math.PI * 2);
    g.strokeStyle = "rgba(251,113,133,0.35)";
    g.lineWidth = 1.5;
    g.stroke();
  }

  // X labels: first / middle / last
  g.fillStyle = "rgba(139,154,180,0.9)";
  const fmt = (iso: string) =>
    new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  g.fillText(fmt(points[0]!.checked_at), padL, height - 6);
  const mid = points[Math.floor(points.length / 2)]!;
  const midLabel = fmt(mid.checked_at);
  g.fillText(midLabel, padL + plotW / 2 - g.measureText(midLabel).width / 2, height - 6);
  const lastLabel = fmt(points[points.length - 1]!.checked_at);
  g.fillText(lastLabel, width - padR - g.measureText(lastLabel).width, height - 6);
}
