// Festive painted wooden carnival wheel palette (high contrast, distinctive holiday tones)
const SLICE_PALETTE = [
  { bg: '#C82333', text: '#FBF6EC' }, // Holly Berry Red
  { bg: '#1F5C45', text: '#FBF6EC' }, // Nordic Spruce
  { bg: '#F4E8CE', text: '#13261E' }, // Warm Parchment Cream
  { bg: '#8F1D2C', text: '#FBF6EC' }, // Mulled Wine
  { bg: '#2B5B73', text: '#FBF6EC' }, // Winter Fjord Slate
  { bg: '#D4742A', text: '#FBF6EC' }, // Spiced Clove Orange
  { bg: '#2F7356', text: '#FBF6EC' }, // Mistletoe Pine
  { bg: '#E5B24B', text: '#13261E' }, // Burnished Gold Leaf
];

// Smooth 10-second gradual slowdown curve: brisk initial spin, long suspenseful coasting crawl
export function spinEasing(t) {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3.2);
}

export class GiftWheelRenderer {
  constructor(canvas, { onProgress = null } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onProgress = onProgress;
    this.slices = [];
    this.rotationDeg = 0;
    this.flapperKick = 0;
    this.lastPegIndex = null;
    this.animFrame = null;
    this.activeSpin = null;

    this.handleResize = this.handleResize.bind(this);
    window.addEventListener('resize', this.handleResize);
    this.handleResize();
  }

  handleResize() {
    const rect = this.canvas.getBoundingClientRect();
    const size = Math.max(280, Math.floor(rect.width || 480));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.canvas.width !== size * dpr || this.canvas.height !== size * dpr) {
      this.canvas.width = size * dpr;
      this.canvas.height = size * dpr;
    }
    this.draw();
  }

  setSlicesAndRotation(slices, rotationDeg) {
    this.slices = Array.isArray(slices) ? slices : [];
    if (!this.activeSpin && typeof rotationDeg === 'number') {
      this.rotationDeg = rotationDeg;
    }
    this.draw();
  }

  startSynchronizedSpin({ startRotation, targetRotation, durationMs, elapsedMs = 0 }) {
    this.stopAnimation();
    const localStart = performance.now() - Math.max(0, elapsedMs);
    this.lastPegIndex = null;

    this.activeSpin = {
      startRotation,
      targetRotation,
      durationMs,
      localStart,
    };

    const tick = (now) => {
      if (!this.activeSpin) return;
      const elapsed = Math.max(0, now - this.activeSpin.localStart);
      const t = Math.min(1, elapsed / this.activeSpin.durationMs);
      const eased = spinEasing(t);

      const prevRot = this.rotationDeg;
      this.rotationDeg =
        this.activeSpin.startRotation +
        (this.activeSpin.targetRotation - this.activeSpin.startRotation) * eased;

      // Trigger physical flapper deflection each time a rim peg passes 12 o'clock
      const pegCount = Math.max(4, this.slices.length);
      const pegStep = 360 / pegCount;
      const currentPeg = Math.floor(this.rotationDeg / pegStep);
      if (this.lastPegIndex !== null && currentPeg !== this.lastPegIndex) {
        const angularSpeed = Math.abs(this.rotationDeg - prevRot);
        this.flapperKick = Math.min(26, Math.max(7, angularSpeed * 1.6));
      }
      this.lastPegIndex = currentPeg;
      this.flapperKick *= 0.84;

      if (this.onProgress) {
        const remainingSec = Math.max(0, (this.activeSpin.durationMs - elapsed) / 1000);
        this.onProgress(t, remainingSec);
      }

      this.draw();

      if (t < 1) {
        this.animFrame = requestAnimationFrame(tick);
      } else {
        this.rotationDeg = this.activeSpin.targetRotation;
        this.flapperKick = 0;
        this.activeSpin = null;
        this.draw();
        if (this.onProgress) {
          this.onProgress(1, 0);
        }
      }
    };

    this.animFrame = requestAnimationFrame(tick);
  }

  stopAnimation(finalRotation = null) {
    if (this.animFrame) {
      cancelAnimationFrame(this.animFrame);
      this.animFrame = null;
    }
    this.activeSpin = null;
    this.flapperKick = 0;
    if (typeof finalRotation === 'number') {
      this.rotationDeg = finalRotation;
    }
    this.draw();
  }

  draw() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (!w || !h) return;

    ctx.clearRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2 + h * 0.018;
    const outerRadius = Math.min(w, h) * 0.435;
    const wheelRadius = outerRadius * 0.925;

    // Soft drop shadow beneath wooden rim
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy + outerRadius * 0.03, outerRadius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(4, 12, 9, 0.48)';
    ctx.fill();
    ctx.restore();

    // Outer lacquered wood & burnished brass bezel
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
    const rimGrad = ctx.createRadialGradient(cx, cy, wheelRadius * 0.95, cx, cy, outerRadius);
    rimGrad.addColorStop(0, '#E2A83B');
    rimGrad.addColorStop(0.35, '#593318');
    rimGrad.addColorStop(0.85, '#3B200E');
    rimGrad.addColorStop(1, '#E2A83B');
    ctx.fillStyle = rimGrad;
    ctx.fill();
    ctx.restore();

    const count = this.slices.length;
    const rotRad = (this.rotationDeg * Math.PI) / 180;

    if (count === 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, wheelRadius, 0, Math.PI * 2);
      ctx.fillStyle = '#173329';
      ctx.fill();
      ctx.fillStyle = '#B5D1C5';
      ctx.font = `600 ${Math.round(wheelRadius * 0.09)}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('All gifts matched!', cx, cy);
      ctx.restore();
      return;
    }

    const sliceAngleRad = (Math.PI * 2) / count;

    for (let i = 0; i < count; i++) {
      const slice = this.slices[i];
      let paletteIdx = (slice.colorIndex ?? i) % SLICE_PALETTE.length;
      // Prevent adjacent slices from sharing the exact same fill when wrapping around
      if (count > 1 && i === count - 1) {
        const firstIdx = (this.slices[0].colorIndex ?? 0) % SLICE_PALETTE.length;
        const prevIdx = (this.slices[i - 1].colorIndex ?? i - 1) % SLICE_PALETTE.length;
        if (paletteIdx === firstIdx || paletteIdx === prevIdx) {
          paletteIdx = (firstIdx + 1) % SLICE_PALETTE.length;
          if (paletteIdx === prevIdx) {
            paletteIdx = (paletteIdx + 1) % SLICE_PALETTE.length;
          }
        }
      }

      const style = SLICE_PALETTE[paletteIdx];
      const startAngle = -Math.PI / 2 + rotRad + i * sliceAngleRad;
      const endAngle = startAngle + sliceAngleRad;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, wheelRadius, startAngle, endAngle);
      ctx.closePath();
      ctx.fillStyle = style.bg;
      ctx.fill();

      // If only 1 slice is on the wheel, add subtle radial wood-panel ribs so rotation is clearly visible
      if (count === 1) {
        for (let k = 0; k < 8; k++) {
          const ribAngle = startAngle + (k * Math.PI) / 4;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(ribAngle) * wheelRadius, cy + Math.sin(ribAngle) * wheelRadius);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
          ctx.lineWidth = Math.max(1.5, wheelRadius * 0.01);
          ctx.stroke();
        }
      } else {
        ctx.strokeStyle = '#E2A83B';
        ctx.lineWidth = Math.max(1.5, wheelRadius * 0.011);
        ctx.stroke();
      }

      // Draw Gift Owner Name radially along slice bisector
      const midAngle = startAngle + sliceAngleRad / 2;
      ctx.translate(cx, cy);
      ctx.rotate(midAngle);

      const label = this.truncateLabel(slice.name, count);
      const fontSize = this.computeFontSize(wheelRadius, count, label.length);
      ctx.font = `700 ${fontSize}px "Fraunces", Georgia, serif`;
      ctx.fillStyle = style.text;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      ctx.shadowColor = style.text === '#FBF6EC' ? 'rgba(0, 0, 0, 0.36)' : 'rgba(255, 255, 255, 0.25)';
      ctx.shadowBlur = 4;
      ctx.fillText(`🎁 ${label}`, wheelRadius * 0.87, 0);
      ctx.restore();
    }

    // Inner decorative gold ring
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, wheelRadius, 0, Math.PI * 2);
    ctx.strokeStyle = '#E2A83B';
    ctx.lineWidth = Math.max(2, wheelRadius * 0.018);
    ctx.stroke();
    ctx.restore();

    // Brass pegs around the bezel
    const pegCount = Math.max(4, count);
    const pegRadius = Math.max(3.5, outerRadius * 0.024);
    const pegOrbit = (outerRadius + wheelRadius) / 2;
    for (let i = 0; i < pegCount; i++) {
      const a = -Math.PI / 2 + rotRad + (i * Math.PI * 2) / pegCount;
      const px = cx + Math.cos(a) * pegOrbit;
      const py = cy + Math.sin(a) * pegOrbit;
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, pegRadius, 0, Math.PI * 2);
      ctx.fillStyle = '#F6CE71';
      ctx.fill();
      ctx.strokeStyle = '#3B200E';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }

    // Center brass & holly hub cap
    const hubRadius = wheelRadius * 0.16;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, hubRadius, 0, Math.PI * 2);
    ctx.fillStyle = '#E2A83B';
    ctx.fill();
    ctx.lineWidth = Math.max(2, wheelRadius * 0.015);
    ctx.strokeStyle = '#3B200E';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, hubRadius * 0.68, 0, Math.PI * 2);
    ctx.fillStyle = '#173329';
    ctx.fill();

    // 8-point holiday star inside hub
    ctx.fillStyle = '#F4C35E';
    ctx.font = `${Math.round(hubRadius * 0.85)}px serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('✦', cx, cy + 1);
    ctx.restore();

    // Top 12 o'clock physical flapper pointer
    this.drawPointer(cx, cy - outerRadius * 0.98, outerRadius);
  }

  drawPointer(px, py, outerRadius) {
    const ctx = this.ctx;
    const pointerLen = outerRadius * 0.18;
    const pointerHalfW = outerRadius * 0.072;

    ctx.save();
    ctx.translate(px, py);
    // Deflect slightly right when kicked by clockwise-moving pegs
    ctx.rotate((-this.flapperKick * Math.PI) / 180);

    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;

    ctx.beginPath();
    ctx.moveTo(-pointerHalfW, -pointerLen * 0.28);
    ctx.lineTo(pointerHalfW, -pointerLen * 0.28);
    ctx.lineTo(0, pointerLen * 0.86);
    ctx.closePath();
    ctx.fillStyle = '#C82333';
    ctx.fill();
    ctx.lineWidth = Math.max(2, outerRadius * 0.012);
    ctx.strokeStyle = '#F4C35E';
    ctx.stroke();

    // Brass pivot rivet
    ctx.beginPath();
    ctx.arc(0, -pointerLen * 0.1, pointerHalfW * 0.42, 0, Math.PI * 2);
    ctx.fillStyle = '#F4C35E';
    ctx.fill();
    ctx.restore();
  }

  truncateLabel(name, sliceCount) {
    const maxChars = sliceCount > 14 ? 11 : sliceCount > 8 ? 14 : 18;
    if (name.length <= maxChars) return name;
    return `${name.slice(0, maxChars - 1)}…`;
  }

  computeFontSize(wheelRadius, sliceCount, charLen) {
    let factor = 0.088;
    if (sliceCount >= 8) factor = 0.072;
    if (sliceCount >= 12) factor = 0.058;
    if (sliceCount >= 18) factor = 0.046;
    if (charLen > 12) factor *= 0.88;
    return Math.max(12, Math.round(wheelRadius * factor));
  }
}

export class ConfettiBurst {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.particles = [];
    this.animId = null;
  }

  fire() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = window.innerWidth * dpr;
    this.canvas.height = window.innerHeight * dpr;
    const w = this.canvas.width;
    const h = this.canvas.height;

    const colors = ['#C82333', '#E2A83B', '#F4C35E', '#9FD8C4', '#FBF6EC', '#236B4E'];
    this.particles = [];

    for (let i = 0; i < 110; i++) {
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
      const speed = (6 + Math.random() * 14) * dpr;
      this.particles.push({
        x: w * 0.5 + (Math.random() - 0.5) * w * 0.22,
        y: h * 0.52,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 3 * dpr,
        size: (5 + Math.random() * 7) * dpr,
        color: colors[i % colors.length],
        rot: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * 0.22,
        alpha: 1,
      });
    }

    if (this.animId) cancelAnimationFrame(this.animId);

    const step = () => {
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      let alive = 0;
      for (const p of this.particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.32 * dpr;
        p.vx *= 0.99;
        p.rot += p.vRot;
        p.alpha -= 0.0085;
        if (p.alpha <= 0 || p.y > this.canvas.height + 30) continue;
        alive++;
        this.ctx.save();
        this.ctx.globalAlpha = Math.max(0, p.alpha);
        this.ctx.translate(p.x, p.y);
        this.ctx.rotate(p.rot);
        this.ctx.fillStyle = p.color;
        this.ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
        this.ctx.restore();
      }
      if (alive > 0) {
        this.animId = requestAnimationFrame(step);
      } else {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.animId = null;
      }
    };

    this.animId = requestAnimationFrame(step);
  }
}
