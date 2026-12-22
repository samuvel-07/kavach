import React, { useEffect, useRef } from 'react';

const PROCESSING_STATES = new Set(['TRANSCRIBING', 'UNDERSTANDING', 'RETRIEVING', 'VERIFYING', 'CONNECTING']);

export default function AudioOrb({ state = 'IDLE', energyRef, reducedMotion = false, size = 260 }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    ctx.scale(dpr, dpr);

    const cx = size / 2;
    const cy = size / 2;
    const baseR = size * 0.24;

    const particles = Array.from({ length: 28 }, (_, i) => ({
      angle: (i / 28) * Math.PI * 2,
      speed: 0.008 + (i % 5) * 0.003,
      dist: baseR + 18 + (i % 4) * 9,
      r: 1.5 + (i % 3) * 0.7,
    }));

    let rafId;
    let phase = 0;
    let smoothEnergy = 0;

    function draw() {
      const targetEnergy = energyRef?.current || 0;
      smoothEnergy += (targetEnergy - smoothEnergy) * 0.22;
      phase += reducedMotion ? 0 : 0.03;

      ctx.clearRect(0, 0, size, size);

      const isListening = state === 'LISTENING' || state === 'SPEECH_DETECTED';
      const isProcessing = PROCESSING_STATES.has(state);
      const isSpeaking = state === 'SPEAKING';
      const isError = state === 'ERROR';
      const isInterrupted = state === 'INTERRUPTED';

      let strokeColor = 'rgba(148, 163, 184, 0.55)';
      let coreFill = 'rgba(17, 27, 43, 0.92)';
      let glowColor = 'rgba(56, 189, 248, 0.08)';

      if (isListening) {
        strokeColor = state === 'SPEECH_DETECTED' ? '#38BDF8' : 'rgba(56, 189, 248, 0.72)';
        glowColor = 'rgba(56, 189, 248, 0.20)';
      } else if (isProcessing || isInterrupted) {
        strokeColor = '#F5A623';
        glowColor = 'rgba(245, 166, 35, 0.18)';
      } else if (isSpeaking) {
        strokeColor = '#60A5FA';
        glowColor = 'rgba(96, 165, 250, 0.22)';
      } else if (isError) {
        strokeColor = '#F87171';
        glowColor = 'rgba(248, 113, 113, 0.16)';
      }

      const breath = reducedMotion ? 0 : Math.sin(phase) * 3.5;
      const radius = baseR + breath + Math.min(26, smoothEnergy * 55);

      // Restrained radial halo
      const halo = ctx.createRadialGradient(cx, cy, radius * 0.4, cx, cy, radius + 38);
      halo.addColorStop(0, glowColor);
      halo.addColorStop(1, 'rgba(8, 13, 22, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, radius + 38, 0, Math.PI * 2);
      ctx.fill();

      // State-specific ring visuals
      if (isListening) {
        // Cyan waveform ring responding to real microphone energy
        const spikes = 64;
        ctx.beginPath();
        for (let i = 0; i <= spikes; i++) {
          const a = (i / spikes) * Math.PI * 2;
          const wave = reducedMotion
            ? 0
            : Math.sin(a * 6 + phase * 3.5) * (3 + smoothEnergy * 34)
              + Math.cos(a * 3 - phase * 2.2) * (1.5 + smoothEnergy * 18);
          const rr = radius + (state === 'SPEECH_DETECTED' ? wave : wave * 0.45);
          const x = cx + Math.cos(a) * rr;
          const y = cy + Math.sin(a) * rr;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 2;
        ctx.stroke();
      } else if (isSpeaking) {
        // Controlled concentric audio pulses
        for (let ring = 0; ring < 3; ring++) {
          const rr = radius + ring * (12 + smoothEnergy * 14);
          ctx.beginPath();
          ctx.arc(cx, cy, rr, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(96, 165, 250, ${0.55 - ring * 0.17})`;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      } else if (isProcessing) {
        // Orbiting amber particles
        particles.forEach((p, idx) => {
          p.angle += reducedMotion ? 0 : p.speed * (state === 'CONNECTING' ? 1.8 : 1.3);
          const x = cx + Math.cos(p.angle) * (p.dist + Math.sin(phase + idx) * 4);
          const y = cy + Math.sin(p.angle) * (p.dist + Math.cos(phase + idx) * 4);
          ctx.fillStyle = idx % 2 === 0 ? 'rgba(245, 166, 35, 0.85)' : 'rgba(251, 191, 36, 0.45)';
          ctx.beginPath();
          ctx.arc(x, y, p.r, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      // Inner crisp core circle
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(24, radius * 0.86), 0, Math.PI * 2);
      ctx.fillStyle = coreFill;
      ctx.fill();
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Inner subtle technical hairline
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(18, radius * 0.68), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 1;
      ctx.stroke();

      rafId = requestAnimationFrame(draw);
    }

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, [state, energyRef, reducedMotion, size]);

  return (
    <canvas
      ref={canvasRef}
      className="voice-orb-canvas"
      role="img"
      aria-label={`Voice assistant state: ${state}`}
    />
  );
}
