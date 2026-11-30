const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const depthLimit = 8000;

function random(index) {
  const val = Math.sin(index * 91.739 + 57.747) * 43758.5453;
  return val - Math.floor(val);
}

function drawSubmersible(context, x, y, scale, thrust) {
  context.save();
  context.translate(Math.round(x), Math.round(y));
  context.scale(scale, scale);
  function pixel(color, left, top, width, height) {
    context.fillStyle = color;
    context.fillRect(left, top, width, height);
  }

  if (thrust) {
    context.fillStyle = '#8fe5e81f';
    context.beginPath();
    context.moveTo(26, 6);
    context.lineTo(84, -3);
    context.lineTo(84, 19);
    context.lineTo(26, 9);
    context.closePath();
    context.fill();
    context.fillStyle = '#c7ffd62e';
    context.beginPath();
    context.moveTo(26, 6);
    context.lineTo(58, 3);
    context.lineTo(58, 14);
    context.lineTo(26, 9);
    context.closePath();
    context.fill();
  }

  const outline = '#091624';
  pixel(outline, -7, 5, 13, 7);
  pixel(outline, 0, 1, 29, 15);
  pixel(outline, 3, -1, 22, 19);
  pixel(outline, 8, -4, 13, 6);
  pixel(outline, 11, -7, 4, 5);
  pixel(outline, 5, 17, 20, 3);
  pixel('#572b34', -6, 7, 9, 3);
  pixel('#a85040', -5, 6, 5, 3);
  pixel('#7e443c', 1, 5, 27, 9);
  pixel('#b35b3e', 3, 2, 24, 13);
  pixel('#df874c', 4, 1, 21, 10);
  pixel('#ffb962', 5, 1, 18, 7);
  pixel('#ffd892', 8, 1, 13, 2);
  pixel('#d97a46', 9, -3, 11, 3);
  pixel('#f7b168', 10, -3, 8, 1);
  pixel('#a4e0da', 12, -6, 2, 2);
  pixel('#33676d', 12, -4, 2, 2);
  pixel('#562c35', 7, 14, 16, 3);
  pixel('#d28049', 7, 17, 15, 1);
  pixel('#542e36', 9, 18, 10, 1);
  pixel('#372c36', 11, 3, 13, 9);
  pixel('#346973', 12, 4, 11, 7);
  pixel('#55a6a8', 13, 5, 8, 3);
  pixel('#8cddd2', 14, 5, 5, 1);
  pixel('#bbeddf', 14, 6, 2, 1);
  pixel('#1a434f', 17, 8, 5, 2);
  pixel('#ff9c62', 5, 5, 3, 2);
  pixel('#985041', 5, 11, 4, 1);
  pixel('#4f3334', 25, 5, 4, 5);
  pixel('#f3e6a4', 28, 6, 2, 3);
  pixel('#fff3cb', 29, 6, 1, 2);
  pixel('#fcc077', 2, 7, 2, 1);
  context.restore();
}

function drawFish(ctx, x, y, color, facing, detail) {
  ctx.fillStyle = color;
  ctx.fillRect(x - 2, y, 5, 2);
  ctx.fillRect(x - 1, y - 1, 3, 1);
  ctx.fillRect(x - facing * 3, y - 1, 1, 4);
  if (detail) ctx.fillRect(x + facing, y + 1, 1, 1);
}

export function createOcean({ panorama, canvas, depth }) {
  const context = canvas.getContext('2d');
  const motes = Array.from({ length: 74 }, (_, index) => ({
    x: random(index + 75), y: random(index + 200), size: random(index + 420) > .9 ? 2 : 1,
    speed: .08 + random(index + 720) * .26, light: random(index + 800),
  }));
  let width = 0;
  let height = 0;
  let current = 0;
  let target = 0;
  let previousTime = 0;
  let drawnDepth = -1;
  let diveAt = -10_000;
  let phase = 'surface';

  function measure() {
    const bounds = canvas.getBoundingClientRect();
    width = Math.max(1, Math.round(bounds.width / 3));
    height = Math.max(1, Math.round(bounds.height / 3));
    if (width === canvas.width && height === canvas.height) return;
    canvas.width = width;
    canvas.height = height;
    context.imageSmoothingEnabled = false;
  }
  new ResizeObserver(measure).observe(canvas);
  measure();

  function animate(time) {
    const snap = reducedMotion.matches;
    const dt = clamp(time - previousTime, 0, 40);
    previousTime = time;
    const remainder = target - current;
    current = snap || Math.abs(remainder) < .7 ? target : current + remainder * (1 - Math.exp(-dt / 370));
    const metres = Math.round(current);
    const scroll = clamp(current / depthLimit, 0, 1);
    if (metres !== drawnDepth) {
      depth.textContent = metres.toLocaleString('en-US');
      panorama.style.setProperty('--ocean-y', (scroll * 100).toFixed(2) + '%');
      drawnDepth = metres;
    }

    context.clearRect(0, 0, width, height);
    const t = snap ? 0 : time / 1000;
    for (const mote of motes) {
      const x = Math.floor(mote.x * width + Math.sin(t * mote.speed * 2 + mote.y * 12) * 2);
      const rise = (mote.y + t * mote.speed * .012 + scroll * (1 + mote.light * .9)) % 1;
      const y = Math.floor((1 - rise) * height);
      context.fillStyle = mote.light > .64 ? '#c7f7eb43' : '#79bdd733';
      context.fillRect(x, y, mote.size, mote.size);
    }

    if (scroll < .55) {
      for (let school = 0; school < 3; school += 1) {
        for (let index = 0; index < 6; index += 1) {
          const drift = (t * (.009 + school * .006) + school * .36 + index * .022) % 1;
          const x = Math.round(drift * (width + 32) - 16);
          const y = Math.round(height * (0.36 + school * .115) + Math.sin(t + index) * 2 + random(index) * 5);
          drawFish(context, x, y, ['#497a8b77', '#78b4b970', '#375b777a'][school], 1, index % 2 === 0);
        }
      }
    }
    if (scroll > .2) {
      for (let index = 0; index < 3; index += 1) {
        const x = Math.round(width * [.17, .76, .86][index] + Math.sin(t * .5 + index) * 4);
        const y = Math.round((height * (.56 - index * .065) - t * (1 + index * .15) + height * 999) % height);
        context.fillStyle = '#b489f678';
        context.fillRect(x - 3, y, 7, 2);
        context.fillRect(x - 2, y - 1, 5, 1);
        context.fillStyle = '#99b8e267';
        context.fillRect(x - 2, y + 2, 1, 4);
        context.fillRect(x, y + 2, 1, 5);
        context.fillRect(x + 2, y + 2, 1, 3);
      }
    }

    if (phase !== 'report' && phase !== 'document') {
      const progress = clamp((time - diveAt) / 1400, 0, 1);
      const dip = snap ? 0 : Math.sin(progress * Math.PI) * Math.min(17, 6 + Math.abs(remainder) / 65);
      const compact = height < 130;
      const baseY = compact ? (phase === 'surface' ? .26 : .23) : (phase === 'surface' ? .42 : .36);
      const x = width * .5 - 11;
      const y = height * baseY + Math.sin(t * 1.8) * 1.3 + dip;
      const scale = compact ? .65 : .88;
      const thrust = phase !== 'surface' || scroll > 0;
      for (let index = 0; index < 7; index += 1) {
        const lift = (t * 4.5 + index * 5.4) % 36;
        context.fillStyle = lift < 14 ? '#a3dfd48c' : '#8fc4d250';
        const bx = Math.round(x - 5 - lift / 2 + Math.sin(index + t) * 2);
        const by = Math.round(y + 7 - lift * .9);
        context.fillRect(bx, by, index % 3 === 0 ? 2 : 1, 1);
      }
      drawSubmersible(context, x, y, scale, thrust);
    }
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);

  return {
    update(metres, nextPhase, { instant = false } = {}) {
      if (metres > target && !instant) diveAt = performance.now();
      target = metres;
      if (instant) current = target;
      phase = nextPhase;
    },
  };
}
