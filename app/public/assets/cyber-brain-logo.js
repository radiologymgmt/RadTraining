/**
 * CyberBrainLogo — Interactive Canvas Brand Emblem
 * Radiology Enterprise Training Hub | Radiology Management LLC
 *
 * Faithful vanilla JS implementation of app/components/CyberBrainLogo.tsx
 * with rotating 6-blade optical aperture, cybernetic/organic dual-hemisphere
 * brain, neon R/M circuit traces, traveling energy packets, click shockwave,
 * pointer 3D parallax, IntersectionObserver pause, and optional HUD controls.
 */
(function (global) {
  'use strict';

  function mountCyberBrainLogo(target, options) {
    var container = typeof target === 'string' ? document.querySelector(target) : target;
    if (!container) return null;

    if (typeof container._cyberBrainCleanup === 'function') {
      container._cyberBrainCleanup();
    }

    var opts = Object.assign(
      {
        fastMode: false,
        showControls: false,
        interactive: true,
        ariaLabel: 'Radiology Management LLC Interactive Logo',
      },
      options || {}
    );

    container.innerHTML = '';
    container.style.position = container.style.position || 'relative';
    container.style.overflow = 'hidden';
    container.style.userSelect = 'none';
    if (opts.interactive) {
      container.style.cursor = 'pointer';
    }
    container.setAttribute('role', 'img');
    container.setAttribute('aria-label', opts.ariaLabel);

    var canvas = document.createElement('canvas');
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    container.appendChild(canvas);

    var ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;

    var fastMode = Boolean(opts.fastMode);
    var width = container.clientWidth || 400;
    var height = container.clientHeight || 400;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);

    function updateSize() {
      if (!container || !canvas) return;
      width = Math.max(container.clientWidth, 40);
      height = Math.max(container.clientHeight, 40);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    updateSize();

    // Animation state
    var lastTime = performance.now();
    var elapsed = 0;
    var wheelAngle = 0;
    var pulseIntensity = 0;
    var shockwaves = [];
    var isVisible = true;
    var rafId = 0;

    // Pointer tilt state
    var targetTiltX = 0;
    var targetTiltY = 0;
    var currentTiltX = 0;
    var currentTiltY = 0;

    // Bokeh particles
    var particles = Array.from({ length: 32 }, function () {
      return {
        angle: Math.random() * Math.PI * 2,
        dist: 0.22 + Math.random() * 0.42,
        speed: (0.04 + Math.random() * 0.08) * (Math.random() > 0.5 ? 1 : -1),
        size: 1.1 + Math.random() * 2.2,
        phase: Math.random() * Math.PI * 2,
      };
    });

    function buildTraces(dir) {
      return [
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
    }

    var leftTraces = buildTraces(-1);
    var rightTraces = buildTraces(1);

    function drawNeonLetter(letter, cx, cy) {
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

      ctx.shadowBlur = 0;
      ctx.fillStyle = '#8ef6ff';
      ctx.beginPath();
      ctx.arc(letter === 'R' ? -18 : -26, -30, 2, 0, Math.PI * 2);
      ctx.arc(letter === 'R' ? -18 : 26, 30, 2, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }

    function drawBrain(breathe) {
      ctx.save();
      ctx.scale(breathe, breathe);

      var glowBoost = 12 + pulseIntensity * 14;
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

      ctx.shadowBlur = 4;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#7ef3ff';
      var leftWires = [
        [[-14, -68], [-14, -20], [-28, -6], [-28, 46]],
        [[-26, -62], [-26, -32], [-44, -14], [-44, 34]],
        [[-40, -48], [-40, -24], [-60, -4], [-60, 22]],
        [[-14, 12], [-36, 34], [-36, 62]],
        [[-52, 28], [-52, 54]],
      ];
      leftWires.forEach(function (wire) {
        ctx.beginPath();
        wire.forEach(function (pt, idx) {
          if (idx === 0) ctx.moveTo(pt[0], pt[1]);
          else ctx.lineTo(pt[0], pt[1]);
        });
        ctx.stroke();
        var last = wire[wire.length - 1];
        ctx.beginPath();
        ctx.arc(last[0], last[1], 2.2, 0, Math.PI * 2);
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

      ctx.shadowBlur = 4;
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#7ef3ff';
      var folds = [
        [14, -64, 42, -62, 48, -42],
        [18, -36, 56, -42, 66, -18],
        [14, -12, 44, -16, 54, 6],
        [20, 14, 62, 10, 68, 34],
        [14, 42, 46, 38, 44, 64],
      ];
      folds.forEach(function (f) {
        ctx.beginPath();
        ctx.moveTo(f[0], f[1]);
        ctx.quadraticCurveTo(f[2], f[3], f[4], f[5]);
        ctx.stroke();
      });

      // Central corpus callosum energy seam
      var seamGrad = ctx.createLinearGradient(0, -84, 0, 84);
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
    }

    function renderTraces(traces) {
      traces.forEach(function (tr) {
        ctx.strokeStyle = 'rgba(72, 228, 255, 0.65)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        tr.pts.forEach(function (pt, idx) {
          if (idx === 0) ctx.moveTo(pt[0], pt[1]);
          else ctx.lineTo(pt[0], pt[1]);
        });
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

        var progress = (((elapsed * 0.32 + tr.delay) % 1) + 1) % 1;
        var totalSegs = tr.pts.length - 1;
        var scaledPos = progress * totalSegs;
        var segIdx = Math.max(0, Math.min(Math.floor(scaledPos), totalSegs - 1));
        var segT = scaledPos - segIdx;
        var p1 = tr.pts[segIdx];
        var p2 = tr.pts[segIdx + 1];
        var px = p1[0] + (p2[0] - p1[0]) * segT;
        var py = p1[1] + (p2[1] - p1[1]) * segT;

        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = '#00e5ff';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(px, py, 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      });
    }

    function drawFrame(now) {
      var dt = Math.max(0, Math.min((now - lastTime) / 1000, 0.1));
      lastTime = now;

      var speedMult = fastMode ? 2.4 : 1.0;
      elapsed += dt * speedMult;

      var wheelSpeed = (fastMode ? 0.22 : 0.075) + pulseIntensity * 0.25;
      wheelAngle += dt * wheelSpeed;
      pulseIntensity = Math.max(0, pulseIntensity - dt * 1.1);

      currentTiltX += (targetTiltX - currentTiltX) * Math.min(1, dt * 6);
      currentTiltY += (targetTiltY - currentTiltY) * Math.min(1, dt * 6);

      // Edge-to-edge borderless background
      var bgGrad = ctx.createRadialGradient(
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

      // Fit full width/height cleanly even in wide/compact containers
      var scale = Math.min(width / 820, height / 520);
      var parallaxPx = Math.min(14, Math.min(width, height) * 0.04);

      ctx.save();
      ctx.translate(width / 2 + currentTiltX * parallaxPx, height / 2 + currentTiltY * parallaxPx);
      ctx.scale(scale, scale);

      // Subtle background grid
      ctx.strokeStyle = 'rgba(56, 232, 255, 0.05)';
      ctx.lineWidth = 1;
      var gridStep = 48;
      var gridExtent = Math.max(width, height) / Math.max(scale, 0.05);
      ctx.beginPath();
      for (var gx = -gridExtent; gx <= gridExtent; gx += gridStep) {
        ctx.moveTo(gx, -gridExtent);
        ctx.lineTo(gx, gridExtent);
      }
      for (var gy = -gridExtent; gy <= gridExtent; gy += gridStep) {
        ctx.moveTo(-gridExtent, gy);
        ctx.lineTo(gridExtent, gy);
      }
      ctx.stroke();

      // Subtle medical/tech '+' crosses
      var crosses = [
        [-195, -245, 16],
        [210, -250, 22],
        [-195, 255, 16],
        [205, 255, 22],
      ];
      ctx.strokeStyle = 'rgba(72, 220, 255, 0.14)';
      ctx.lineWidth = 1.5;
      crosses.forEach(function (c) {
        var cx = c[0], cy = c[1], s = c[2], t = s * 0.34;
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
      particles.forEach(function (p) {
        var a = p.angle + elapsed * p.speed;
        var r = p.dist * 620;
        var px = Math.cos(a) * r;
        var py = Math.sin(a) * r;
        var alpha = 0.25 + 0.45 * Math.sin(elapsed * 1.4 + p.phase);
        ctx.fillStyle = 'rgba(110, 244, 255, ' + alpha.toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(px, py, p.size, 0, Math.PI * 2);
        ctx.fill();
      });

      renderTraces(leftTraces);
      renderTraces(rightTraces);

      // Neon "R" and "M" letters
      drawNeonLetter('R', -280, 0);
      drawNeonLetter('M', 280, 0);

      // Rotating Exterior Aperture Wheel
      ctx.save();
      ctx.rotate(wheelAngle);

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

      ctx.fillStyle = 'rgba(4, 22, 40, 0.85)';
      ctx.strokeStyle = '#1888b8';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(0, 0, 186, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      var bladeCount = 6;
      var irisContraction = pulseIntensity * 14;
      var innerR = 114 - irisContraction;
      var outerR = 178;

      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, outerR, 0, Math.PI * 2);
      ctx.arc(0, 0, innerR, 0, Math.PI * 2, true);
      ctx.clip();

      for (var i = 0; i < bladeCount; i++) {
        var a0 = (i * Math.PI * 2) / bladeCount;
        var a1 = a0 + (Math.PI * 2) / bladeCount;

        ctx.save();
        var bladeGrad = ctx.createLinearGradient(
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

        ctx.strokeStyle = '#7bf2ff';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
        ctx.lineTo(Math.cos(a0 + 0.42) * outerR, Math.sin(a0 + 0.42) * outerR);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();

      ctx.strokeStyle = '#9cf8ff';
      ctx.shadowColor = '#00e5ff';
      ctx.shadowBlur = 12;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(0, 0, innerR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;

      [-0.75, 2.38].forEach(function (flareAngle) {
        var fx = Math.cos(flareAngle) * 148;
        var fy = Math.sin(flareAngle) * 148;
        var flareGrad = ctx.createRadialGradient(fx, fy, 1, fx, fy, 26);
        flareGrad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
        flareGrad.addColorStop(0.35, 'rgba(56, 232, 255, 0.6)');
        flareGrad.addColorStop(1, 'rgba(56, 232, 255, 0)');
        ctx.fillStyle = flareGrad;
        ctx.beginPath();
        ctx.arc(fx, fy, 26, 0, Math.PI * 2);
        ctx.fill();
      });

      ctx.restore();

      // Central Cybernetic Brain
      var breathe = 1 + Math.sin(elapsed * 1.4) * 0.018 + pulseIntensity * 0.04;
      drawBrain(breathe);

      // Interactive shockwaves
      shockwaves = shockwaves.filter(function (sw) { return sw.alpha > 0.01; });
      shockwaves.forEach(function (sw) {
        sw.r += dt * 260;
        sw.alpha *= Math.pow(0.18, dt);
        ctx.strokeStyle = 'rgba(120, 248, 255, ' + sw.alpha.toFixed(3) + ')';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, sw.r, 0, Math.PI * 2);
        ctx.stroke();
      });

      ctx.restore();

      if (isVisible) {
        rafId = requestAnimationFrame(drawFrame);
      }
    }

    function triggerPulse() {
      pulseIntensity = 1.0;
      shockwaves.push({ r: 108, alpha: 0.85 });
    }

    function onPointerMove(e) {
      if (!opts.interactive) return;
      var rect = container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      targetTiltX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      targetTiltY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    }

    function onPointerLeave() {
      targetTiltX = 0;
      targetTiltY = 0;
    }

    function onClick() {
      if (opts.interactive) triggerPulse();
    }

    container.addEventListener('pointermove', onPointerMove);
    container.addEventListener('pointerleave', onPointerLeave);
    container.addEventListener('click', onClick);

    // Optional floating interactive controls
    if (opts.showControls) {
      var bar = document.createElement('div');
      bar.className = 'absolute bottom-2.5 left-1/2 -translate-x-1/2 flex items-center gap-2 px-3 py-1 rounded-full bg-slate-950/75 border border-cyan-400/30 backdrop-blur-md text-[11px] text-cyan-100 shadow-lg z-10';
      bar.addEventListener('click', function (e) { e.stopPropagation(); });

      var btnPulse = document.createElement('button');
      btnPulse.type = 'button';
      btnPulse.textContent = 'Pulse';
      btnPulse.className = 'px-2.5 py-0.5 rounded-full bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/40 transition font-semibold';
      btnPulse.addEventListener('click', triggerPulse);

      var btnSpeed = document.createElement('button');
      btnSpeed.type = 'button';
      btnSpeed.textContent = 'Speed: ' + (fastMode ? 'Fast' : 'Slow');
      btnSpeed.className = 'px-2.5 py-0.5 rounded-full bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-400/40 transition font-semibold';
      btnSpeed.addEventListener('click', function () {
        fastMode = !fastMode;
        btnSpeed.textContent = 'Speed: ' + (fastMode ? 'Fast' : 'Slow');
      });

      bar.appendChild(btnPulse);
      bar.appendChild(btnSpeed);
      container.appendChild(bar);
    }

    var io = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        function (entries) {
          var visible = entries[0] ? entries[0].isIntersecting : true;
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
      io.observe(container);
    }

    var ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(function () {
        updateSize();
        if (isVisible) {
          cancelAnimationFrame(rafId);
          drawFrame(performance.now());
        }
      });
      ro.observe(container);
    }

    // Draw first frame immediately and kick off animation loop
    drawFrame(performance.now());

    function cleanup() {
      cancelAnimationFrame(rafId);
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerleave', onPointerLeave);
      container.removeEventListener('click', onClick);
      if (io) io.disconnect();
      if (ro) ro.disconnect();
    }

    container._cyberBrainCleanup = cleanup;
    return { triggerPulse: triggerPulse, cleanup: cleanup };
  }

  global.mountCyberBrainLogo = mountCyberBrainLogo;
})(window);
