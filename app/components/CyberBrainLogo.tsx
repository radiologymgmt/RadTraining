import React, { useEffect, useRef, useState } from 'react';

export interface CyberBrainLogoProps {
  /** CSS class for sizing/positioning (e.g. "w-full h-96" or "w-14 h-14 rounded-xl") */
  className?: string;
  /** Toggle fast/overdrive animation speed */
  fastMode?: boolean;
  /** Show subtle floating interactive controls at the bottom */
  showControls?: boolean;
  /** Enable click/tap shockwave pulse and pointer 3D parallax */
  interactive?: boolean;
}

export const CyberBrainLogo: React.FC<CyberBrainLogoProps> = ({
  className = 'w-full h-96',
  fastMode: initialFastMode = false,
  showControls = false,
  interactive = true,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fastMode, setFastMode] = useState(initialFastMode);
  const fastModeRef = useRef(fastMode);

  useEffect(() => {
    fastModeRef.current = fastMode;
  }, [fastMode]);

  // Trigger an optical aperture contraction + shockwave programmatically or via click
  const triggerPulseRef = useRef<() => void>(() => {});

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    let width = container.clientWidth || 400;
    let height = container.clientHeight || 400;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const updateSize = () => {
      if (!container || !canvas) return;
      width = Math.max(container.clientWidth, 40);
      height = Math.max(container.clientHeight, 40);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    updateSize();

    // Animation state
    let lastTime = performance.now();
    let elapsed = 0;
    let wheelAngle = 0;
    let pulseIntensity = 0;
    let shockwaves: { r: number; alpha: number }[] = [];
    let isVisible = true;
    let rafId = 0;

    // Pointer tilt state
    let targetTiltX = 0;
    let targetTiltY = 0;
    let currentTiltX = 0;
    let currentTiltY = 0;

    // Bokeh particles
    const particles = Array.from({ length: 32 }, () => ({
      angle: Math.random() * Math.PI * 2,
      dist: 0.22 + Math.random() * 0.42,
      speed: (0.04 + Math.random() * 0.08) * (Math.random() > 0.5 ? 1 : -1),
      size: 1.1 + Math.random() * 2.2,
      phase: Math.random() * Math.PI * 2,
    }));

    // Circuit trace definitions
    interface Trace {
      pts: [number, number][];
      node?: [number, number];
      solidNode?: boolean;
      delay: number;
    }

    const buildTraces = (dir: -1 | 1): Trace[] => [
      { pts: [[dir * 135, -75], [dir * 185, -125], [dir * 240, -125]], node: [dir * 240, -125], delay: 0.0 },
      { pts: [[dir * 155, -55], [dir * 195, -55], [dir * 218, -78]], node: [dir * 218, -78], solidNode: true, delay: 0.25 },
      { pts: [[dir * 165, -35], [dir * 215, -35], [dir * 255, -75], [dir * 285, -75]], node: [dir * 285, -75], delay: 0.5 },
      { pts: [[dir * 172, -18], [dir * 225, -18], [dir * 265, -58], [dir * 320, -58], [dir * 355, -92]], node: [dir * 355, -92], delay: 0.15 },
      { pts: [[dir * 176, -6], [dir * 235, -6], [dir * 270, -40], [dir * 315, -40]], node: [dir * 315, -40], delay: 0.65 },
      { pts: [[dir * 178, 6], [dir * 240, 6]], delay: 0.35 },
      { pts: [[dir * 176, 18], [dir * 235, 18], [dir * 270, 52], [dir * 315, 52]], node: [dir * 315, 52], delay: 0.8 },
      { pts: [[dir * 172, 32], [dir * 225, 32], [dir * 265, 72], [dir * 320, 72], [dir * 355, 106]], node: [dir * 355, 106], delay: 0.45 },
      { pts: [[dir * 165, 48], [dir * 215, 48], [dir * 255, 88], [dir * 285, 88]], node: [dir * 285, 88], delay: 0.1 },
      { pts: [[dir * 155, 68], [dir * 195, 68], [dir * 218, 91]], node: [dir * 218, 91], solidNode: true, delay: 0.7 },
      { pts: [[dir * 135, 88], [dir * 185, 138], [dir * 240, 138]], node: [dir * 240, 138], delay: 0.55 },
      { pts: [[dir * 335, -22], [dir * 365, -22]], node: [dir * 365, -22], delay: 0.3 },
      { pts: [[dir * 335, 0], [dir * 375, 0]], delay: 0.6 },
      { pts: [[dir * 335, 22], [dir * 365, 22]], node: [dir * 365, 22], delay: 0.9 },
    ];

    const leftTraces = buildTraces(-1);
    const rightTraces = buildTraces(1);

    const drawNeonLetter = (letter: 'R' | 'M', cx: number, cy: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.strokeStyle = '#38e8ff';
      ctx.fillStyle = 'rgba(10, 45, 72, 0.75)';
      ctx.lineWidth = 2.4;
      ctx.shadowColor = '#00e5ff';
      ctx.shadowBlur = 10;

      ctx.beginPath();
      if (letter === 'R') {
        ctx.moveTo(-26, -42);
        ctx.lineTo(6, -42);
        ctx.quadraticCurveTo(28, -42, 28, -18);
        ctx.quadraticCurveTo(28, 2, 10, 6);
        ctx.lineTo(30, 42);
        ctx.lineTo(12, 42);
        ctx.lineTo(-5, 8);
        ctx.lineTo(-11, 8);
        ctx.lineTo(-11, 42);
        ctx.lineTo(-26, 42);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Inner cutout
        ctx.beginPath();
        ctx.moveTo(-11, -28);
        ctx.lineTo(4, -28);
        ctx.quadraticCurveTo(13, -28, 13, -18);
        ctx.quadraticCurveTo(13, -8, 4, -8);
        ctx.lineTo(-11, -8);
        ctx.closePath();
        ctx.fillStyle = '#041424';
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.moveTo(-34, 42);
        ctx.lineTo(-34, -42);
        ctx.lineTo(-16, -42);
        ctx.lineTo(0, -10);
        ctx.lineTo(16, -42);
        ctx.lineTo(34, -42);
        ctx.lineTo(34, 42);
        ctx.lineTo(19, 42);
        ctx.lineTo(19, -14);
        ctx.lineTo(4, 15);
        ctx.lineTo(-4, 15);
        ctx.lineTo(-19, -14);
        ctx.lineTo(-19, 42);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // Internal circuit pin details on letters
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#8ef6ff';
      ctx.beginPath();
      ctx.arc(letter === 'R' ? -18 : -26, -30, 2, 0, Math.PI * 2);
      ctx.arc(letter === 'R' ? -18 : 26, 30, 2, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    };

    const drawBrain = (breathe: number) => {
      ctx.save();
      ctx.scale(breathe, breathe);

      const glowBoost = 12 + pulseIntensity * 14;
      ctx.shadowColor = '#00e5ff';
      ctx.shadowBlur = glowBoost;

      // Left Hemisphere (Cybernetic Circuit Brain)
      ctx.strokeStyle = '#5ceeff';
      ctx.fillStyle = 'rgba(8, 42, 68, 0.55)';
      ctx.lineWidth = 2.2;

      ctx.beginPath();
      ctx.moveTo(-4, -84);
      ctx.bezierCurveTo(-48, -86, -84, -52, -82, -10);
      ctx.bezierCurveTo(-92, 16, -82, 54, -54, 72);
      ctx.bezierCurveTo(-36, 86, -14, 88, -4, 82);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Left hemisphere internal circuit lines
      ctx.shadowBlur = 4;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#7ef3ff';
      const leftWires: [number, number][][] = [
        [[-14, -68], [-14, -20], [-28, -6], [-28, 46]],
        [[-26, -62], [-26, -32], [-44, -14], [-44, 34]],
        [[-40, -48], [-40, -24], [-60, -4], [-60, 22]],
        [[-14, 12], [-36, 34], [-36, 62]],
        [[-52, 28], [-52, 54]],
      ];
      leftWires.forEach((wire) => {
        ctx.beginPath();
        wire.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.stroke();
        const [nx, ny] = wire[wire.length - 1];
        ctx.beginPath();
        ctx.arc(nx, ny, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = '#b8fbff';
        ctx.fill();
      });

      // Right Hemisphere (Organic Neural Gyri)
      ctx.shadowBlur = glowBoost;
      ctx.strokeStyle = '#5ceeff';
      ctx.fillStyle = 'rgba(8, 42, 68, 0.55)';
      ctx.lineWidth = 2.2;

      ctx.beginPath();
      ctx.moveTo(4, -84);
      ctx.bezierCurveTo(48, -86, 84, -52, 82, -10);
      ctx.bezierCurveTo(92, 16, 82, 54, 54, 72);
      ctx.bezierCurveTo(36, 86, 14, 88, 4, 82);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Organic folds on right hemisphere
      ctx.shadowBlur = 4;
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#7ef3ff';
      const folds: [number, number, number, number, number, number][] = [
        [14, -64, 42, -62, 48, -42],
        [18, -36, 56, -42, 66, -18],
        [14, -12, 44, -16, 54, 6],
        [20, 14, 62, 10, 68, 34],
        [14, 42, 46, 38, 44, 64],
      ];
      folds.forEach(([x1, y1, cx1, cy1, x2, y2]) => {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.quadraticCurveTo(cx1, cy1, x2, y2);
        ctx.stroke();
      });

      // Central corpus callosum energy seam
      const seamGrad = ctx.createLinearGradient(0, -84, 0, 84);
      seamGrad.addColorStop(0, 'rgba(0, 229, 255, 0.1)');
      seamGrad.addColorStop(0.5, 'rgba(180, 252, 255, 0.95)');
      seamGrad.addColorStop(1, 'rgba(0, 229, 255, 0.1)');
      ctx.strokeStyle = seamGrad;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(0, -82);
      ctx.lineTo(0, 82);
      ctx.stroke();

      ctx.restore();
    };

    const drawFrame = (now: number) => {
      const dt = Math.max(0, Math.min((now - lastTime) / 1000, 0.1));
      lastTime = now;

      const speedMult = fastModeRef.current ? 2.4 : 1.0;
      elapsed += dt * speedMult;

      // Smooth exterior wheel rotation (slow & hypnotic)
      const wheelSpeed = (fastModeRef.current ? 0.22 : 0.075) + pulseIntensity * 0.25;
      wheelAngle += dt * wheelSpeed;

      // Decay interactive pulse
      pulseIntensity = Math.max(0, pulseIntensity - dt * 1.1);

      // Smooth pointer tilt interpolation
      currentTiltX += (targetTiltX - currentTiltX) * Math.min(1, dt * 6);
      currentTiltY += (targetTiltY - currentTiltY) * Math.min(1, dt * 6);

      // 1. Edge-to-edge borderless background
      const bgGrad = ctx.createRadialGradient(
        width * 0.62,
        height * 0.35,
        20,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.85
      );
      bgGrad.addColorStop(0, '#0b3b52');
      bgGrad.addColorStop(0.45, '#061d33');
      bgGrad.addColorStop(1, '#020b18');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // Scale coordinate space so full artwork fits cleanly inside any container size
      const baseSpan = 820;
      const scale = Math.min(width, height) / baseSpan;

      ctx.save();
      ctx.translate(width / 2 + currentTiltX * 14, height / 2 + currentTiltY * 14);
      ctx.scale(scale, scale);

      // Subtle background grid
      ctx.strokeStyle = 'rgba(56, 232, 255, 0.05)';
      ctx.lineWidth = 1;
      const gridStep = 48;
      const gridExtent = Math.max(width, height) / scale;
      ctx.beginPath();
      for (let x = -gridExtent; x <= gridExtent; x += gridStep) {
        ctx.moveTo(x, -gridExtent);
        ctx.lineTo(x, gridExtent);
      }
      for (let y = -gridExtent; y <= gridExtent; y += gridStep) {
        ctx.moveTo(-gridExtent, y);
        ctx.lineTo(gridExtent, y);
      }
      ctx.stroke();

      // Subtle medical/tech '+' crosses
      const crosses: [number, number, number][] = [
        [-195, -245, 16],
        [210, -250, 22],
        [-195, 255, 16],
        [205, 255, 22],
      ];
      ctx.strokeStyle = 'rgba(72, 220, 255, 0.14)';
      ctx.lineWidth = 1.5;
      crosses.forEach(([cx, cy, s]) => {
        const t = s * 0.34;
        ctx.beginPath();
        ctx.moveTo(cx - t, cy - s);
        ctx.lineTo(cx + t, cy - s);
        ctx.lineTo(cx + t, cy - t);
        ctx.lineTo(cx + s, cy - t);
        ctx.lineTo(cx + s, cy + t);
        ctx.lineTo(cx + t, cy + t);
        ctx.lineTo(cx + t, cy + s);
        ctx.lineTo(cx - t, cy + s);
        ctx.lineTo(cx - t, cy + t);
        ctx.lineTo(cx - s, cy + t);
        ctx.lineTo(cx - s, cy - t);
        ctx.lineTo(cx - t, cy - t);
        ctx.closePath();
        ctx.stroke();
      });

      // Ambient bokeh particles
      particles.forEach((p) => {
        const a = p.angle + elapsed * p.speed;
        const r = p.dist * 620;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        const alpha = 0.25 + 0.45 * Math.sin(elapsed * 1.4 + p.phase);
        ctx.fillStyle = `rgba(110, 244, 255, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(px, py, p.size, 0, Math.PI * 2);
        ctx.fill();
      });

      // Circuit traces + traveling energy pulses
      const renderTraces = (traces: Trace[]) => {
        traces.forEach((tr) => {
          ctx.strokeStyle = 'rgba(72, 228, 255, 0.65)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          tr.pts.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
          ctx.stroke();

          if (tr.node) {
            ctx.beginPath();
            ctx.arc(tr.node[0], tr.node[1], 4.2, 0, Math.PI * 2);
            if (tr.solidNode) {
              ctx.fillStyle = '#d4fdff';
              ctx.fill();
            } else {
              ctx.fillStyle = '#041628';
              ctx.fill();
              ctx.strokeStyle = '#6cf0ff';
              ctx.lineWidth = 2;
              ctx.stroke();
            }
          }

          // Animated energy packet gliding outward along the trace
          const progress = (((elapsed * 0.32 + tr.delay) % 1) + 1) % 1;
          const totalSegs = tr.pts.length - 1;
          const scaledPos = progress * totalSegs;
          const segIdx = Math.max(0, Math.min(Math.floor(scaledPos), totalSegs - 1));
          const segT = scaledPos - segIdx;
          const [x1, y1] = tr.pts[segIdx];
          const [x2, y2] = tr.pts[segIdx + 1];
          const px = x1 + (x2 - x1) * segT;
          const py = y1 + (y2 - y1) * segT;

          ctx.fillStyle = '#ffffff';
          ctx.shadowColor = '#00e5ff';
          ctx.shadowBlur = 8;
          ctx.beginPath();
          ctx.arc(px, py, 2.4, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;
        });
      };

      renderTraces(leftTraces);
      renderTraces(rightTraces);

      // Neon "R" and "M" letters
      drawNeonLetter('R', -280, 0);
      drawNeonLetter('M', 280, 0);

      // Slowly rotating Exterior Aperture Wheel
      ctx.save();
      ctx.rotate(wheelAngle);

      // Outer concentric HUD rings
      ctx.strokeStyle = 'rgba(56, 232, 255, 0.35)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, 218, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(56, 232, 255, 0.6)';
      ctx.lineWidth = 3.5;
      ctx.setLineDash([95, 35, 140, 40]);
      ctx.beginPath();
      ctx.arc(0, 0, 204, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Dark mechanical housing ring
      ctx.fillStyle = 'rgba(4, 22, 40, 0.85)';
      ctx.strokeStyle = '#1888b8';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(0, 0, 186, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // 6 Optical Aperture Blades
      const bladeCount = 6;
      const irisContraction = pulseIntensity * 14;
      const innerR = 114 - irisContraction;
      const outerR = 178;

      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, outerR, 0, Math.PI * 2);
      ctx.arc(0, 0, innerR, 0, Math.PI * 2, true);
      ctx.clip();

      for (let i = 0; i < bladeCount; i++) {
        const a0 = (i * Math.PI * 2) / bladeCount;
        const a1 = a0 + (Math.PI * 2) / bladeCount;

        ctx.save();
        const bladeGrad = ctx.createLinearGradient(
          Math.cos(a0) * innerR,
          Math.sin(a0) * innerR,
          Math.cos(a1) * outerR,
          Math.sin(a1) * outerR
        );
        bladeGrad.addColorStop(0, '#1ab8e8');
        bladeGrad.addColorStop(0.5, '#0a4b78');
        bladeGrad.addColorStop(1, '#062644');

        ctx.fillStyle = bladeGrad;
        ctx.beginPath();
        ctx.arc(0, 0, outerR, a0, a1);
        ctx.arc(0, 0, innerR, a1, a0, true);
        ctx.closePath();
        ctx.fill();

        // Blade seam line
        ctx.strokeStyle = '#7bf2ff';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
        ctx.lineTo(Math.cos(a0 + 0.42) * outerR, Math.sin(a0 + 0.42) * outerR);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();

      // Glowing inner bezel ring
      ctx.strokeStyle = '#9cf8ff';
      ctx.shadowColor = '#00e5ff';
      ctx.shadowBlur = 12;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(0, 0, innerR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Two orbiting lens flares on the wheel
      [-0.75, 2.38].forEach((flareAngle) => {
        const fx = Math.cos(flareAngle) * 148;
        const fy = Math.sin(flareAngle) * 148;
        const flareGrad = ctx.createRadialGradient(fx, fy, 1, fx, fy, 26);
        flareGrad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
        flareGrad.addColorStop(0.35, 'rgba(56, 232, 255, 0.6)');
        flareGrad.addColorStop(1, 'rgba(56, 232, 255, 0)');
        ctx.fillStyle = flareGrad;
        ctx.beginPath();
        ctx.arc(fx, fy, 26, 0, Math.PI * 2);
        ctx.fill();
      });

      ctx.restore(); // End rotating wheel

      // Upright Central Cybernetic Brain
      const breathe = 1 + Math.sin(elapsed * 1.4) * 0.018 + pulseIntensity * 0.04;
      drawBrain(breathe);

      // Interactive shockwaves
      shockwaves = shockwaves.filter((sw) => sw.alpha > 0.01);
      shockwaves.forEach((sw) => {
        sw.r += dt * 260;
        sw.alpha *= Math.pow(0.18, dt);
        ctx.strokeStyle = `rgba(120, 248, 255, ${sw.alpha.toFixed(3)})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, sw.r, 0, Math.PI * 2);
        ctx.stroke();
      });

      ctx.restore();

      if (isVisible) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    triggerPulseRef.current = () => {
      pulseIntensity = 1.0;
      shockwaves.push({ r: 108, alpha: 0.85 });
    };

    // Pause automatically when scrolled off-screen
    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        const visible = entries[0]?.isIntersecting ?? true;
        if (visible && !isVisible) {
          isVisible = true;
          lastTime = performance.now();
          rafId = requestAnimationFrame(drawFrame);
        } else if (!visible) {
          isVisible = false;
          cancelAnimationFrame(rafId);
        }
      },
      { threshold: 0.05 }
    );
    intersectionObserver.observe(container);

    // Resize smoothly with parent container
    const resizeObserver = new ResizeObserver(() => updateSize());
    resizeObserver.observe(container);

    // Start render loop
    rafId = requestAnimationFrame(drawFrame);

    return () => {
      cancelAnimationFrame(rafId);
      intersectionObserver.disconnect();
      resizeObserver.disconnect();
    };
  }, []);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interactive || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    // Update tilt via custom event or direct ref if desired; handled smoothly
    containerRef.current.style.setProperty('--tilt-x', nx.toFixed(3));
    containerRef.current.style.setProperty('--tilt-y', ny.toFixed(3));
  };

  return (
    <div
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onClick={() => interactive && triggerPulseRef.current()}
      className={`relative overflow-hidden select-none ${interactive ? 'cursor-pointer' : ''} ${className}`}
    >
      <canvas ref={canvasRef} className="block w-full h-full" />

      {showControls && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-950/75 border border-cyan-400/30 backdrop-blur-md text-xs text-cyan-100 shadow-lg"
        >
          <button
            type="button"
            onClick={() => triggerPulseRef.current()}
            className="px-2.5 py-0.5 rounded-full bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/40 transition"
          >
            Pulse
          </button>
          <button
            type="button"
            onClick={() => setFastMode((prev) => !prev)}
            className="px-2.5 py-0.5 rounded-full bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/40 transition"
          >
            Speed: {fastMode ? 'Fast' : 'Slow'}
          </button>
        </div>
      )}
    </div>
  );
};

export default CyberBrainLogo;