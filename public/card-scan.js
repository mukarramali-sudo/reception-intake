// Display-only document scanner. Coordinates are fractions of the original photo.
(() => {
  const ratio = 85.6 / 53.98;
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  // Vote for whole edges, including sloping ones. Compare both sides of the
  // edge so isolated lettering and internal rules don't dominate the vote.
  function lines(pixels, w, h, vertical) {
    const length = vertical ? h : w;
    const depth = vertical ? w : h;
    const at = (x, y) => pixels[vertical ? x * w + y : y * w + x];
    const points = [];
    for (let x = 2; x < length - 2; x++) {
      for (let y = 3; y < depth - 3; y++) {
        const diff = at(x, y + 2) - at(x, y - 2);
        if (Math.abs(diff) < 14 || Math.abs(at(x + 2, y) - at(x - 2, y)) > Math.abs(diff)) continue;
        points.push([x, y, Math.sign(diff)]);
      }
    }
    const candidates = [];
    const minimum = Math.min(w, h) * (vertical ? .16 : .26);
    // Reception photos are held nearly level. Ignore very oblique lines:
    // they are wood grain and table texture, not card edges.
    for (let step = -20; step <= 20; step++) {
      const slope = step / 64;
      const votes = new Int16Array(depth);
      for (const [x, y, sign] of points) {
        const b = Math.round(y - slope * (x - length / 2));
        if (b >= 0 && b < depth) votes[b] += sign;
      }
      for (let b = 1; b < depth - 1; b++) {
        const score = Math.abs(votes[b - 1] + votes[b] + votes[b + 1]) / 3;
        if (score > minimum) candidates.push({ slope, b, score });
      }
    }
    const best = [];
    for (const line of candidates.sort((a, b) => b.score - a.score)) {
      if (best.some(other => Math.abs(other.b - line.b) < 4 && Math.abs(other.slope - line.slope) < .05)) continue;
      best.push(line);
      if (best.length === 24) break;
    }
    return best.sort((a, b) => a.b - b.b);
  }

  function detect(image, front = false) {
    const sample = document.createElement('canvas');
    const factor = 360 / Math.max(image.naturalWidth, image.naturalHeight);
    const w = sample.width = Math.round(image.naturalWidth * factor);
    const h = sample.height = Math.round(image.naturalHeight * factor);
    if (Math.min(w, h) < 75) return null;
    const ctx = sample.getContext('2d');
    ctx.drawImage(image, 0, 0, w, h);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    for (let i = 0; i < gray.length; i++) gray[i] = (rgba[i*4] + 2*rgba[i*4+1] + rgba[i*4+2]) / 4;
    const rows = lines(gray, w, h, false);
    const cols = lines(gray, w, h, true);
    function intersect(row, col) {
      const x = (col.b + col.slope * (row.b - h/2 - row.slope * w/2)) / (1 - col.slope * row.slope);
      return [x, row.b + row.slope * (x - w/2)];
    }
    function support(a, b) {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const scale = 3 / Math.hypot(dx, dy);
      let count = 0;
      for (let k = 2; k <= 38; k++) {
        const x = a[0] + dx * k/40, y = a[1] + dy * k/40;
        const before = gray[Math.round(y - dx*scale)*w + Math.round(x + dy*scale)];
        const after = gray[Math.round(y + dx*scale)*w + Math.round(x - dy*scale)];
        if (Math.abs(after - before) >= 14) count++;
      }
      return count / 37;
    }
    let best = 0, quad = null;
    const floor = front ? .45 : .62;
    for (const top of rows) for (const bottom of rows) {
      if (bottom.b - top.b < h * .14 || Math.abs(top.slope - bottom.slope) > .34) continue;
      for (const left of cols) for (const right of cols) {
        if (right.b - left.b < w * (front ? .29 : .4) || Math.abs(left.slope - right.slope) > .4) continue;
        const q = [intersect(top,left), intersect(top,right), intersect(bottom,right), intersect(bottom,left)];
        const margin = front ? 0 : 3;
        if (q.some(([x,y]) => x < margin || y < margin || x > w-1-margin || y > h-1-margin)) continue;
        const [a,b,c,d] = q.map((p,i) => distance(p,q[(i+1)%4]));
        const aspect = (a+c)/(b+d);
        if (aspect < 1.27 || aspect > 1.98 || Math.abs(a-c) > .24*(a+c) || Math.abs(b-d) > .24*(b+d)) continue;
        const area = (a+c)*(b+d)/4;
        if (area < w*h*(front ? .055 : .09)) continue;
        // Check the strongest edges first; weak candidates are dropped early.
        const sTop = support(q[0], q[1]); if (sTop < floor) continue;
        const sRight = support(q[1], q[2]); if (sRight < floor) continue;
        const sBottom = support(q[2], q[3]); if (sBottom < floor) continue;
        const sLeft = support(q[3], q[0]); if (sLeft < floor) continue;
        const strength = Math.min(sTop, sRight, sBottom, sLeft);
        // Whole-line vote counts keep a faint, real card edge ahead of short
        // bright table texture that happens to sit under one corner.
        const votes = Math.pow(Math.max(1, top.score) * Math.max(1, bottom.score)
          * Math.max(1, left.score) * Math.max(1, right.score), .25);
        const score = area * strength * votes / (1 + Math.abs(aspect - ratio));
        if (score <= best) continue;
        best = score;
        quad = q;
      }
    }
    if (!quad) return null;
    const candidate = quad.map(([x,y]) => [x/w,y/h]);
    const refined = refine(image, candidate, front);
    return valid(refined) ? refined : candidate;
  }

  // Refit each candidate edge at higher resolution. Sample away from rounded
  // corners, discard outliers from text and intersect the four fitted lines.
  function refine(image, quad, front = false) {
    if (!valid(quad)) return null;
    const src = document.createElement('canvas');
    const scale = Math.min(1, 1350/Math.max(image.naturalWidth,image.naturalHeight));
    const w = src.width = Math.round(image.naturalWidth*scale);
    const h = src.height = Math.round(image.naturalHeight*scale);
    const ctx = src.getContext('2d');
    ctx.drawImage(image,0,0,w,h);
    const pixels = ctx.getImageData(0,0,w,h).data;
    const points = quad.map(([x,y]) => [x*w,y*h]);
    const edges = points.map(([x,y],i) => {
      const [u,v] = points[(i+1)%4];
      const dx = u-x, dy = v-y;
      const length = Math.hypot(dx,dy);
      const nx = -dy/length, ny = dx/length;
      const radius = Math.max(4, Math.round(Math.min(w,h)*.022));
      const offsets = [];
      for (let k=5; k<=45; k++) {
        const t = k/50, cx = x+dx*t, cy = y+dy*t;
        const sample = d => {
          const col = Math.round(cx+nx*d), row = Math.round(cy+ny*d);
          if (col<0 || col>=w || row<0 || row>=h) return NaN;
          return pixels[(row*w+col)*4+1];
        };
        let best = 10, offset;
        for (let d=-radius; d<=radius; d++) {
          const score = Math.abs(sample(d+1)-sample(d-1)) + .35*Math.abs(sample(d+2)-sample(d-2)) - Math.abs(d)*.35;
          if (score>best) { best=score; offset=d; }
        }
        if (offset !== undefined) offsets.push([t,offset]);
      }
      const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
      const slopes = [];
      for (const [t,d] of offsets) for (const [s,e] of offsets) {
        if (s-t>.3) slopes.push((e-d)/(s-t));
      }
      if (offsets.length<21 || !slopes.length) return null;
      const slope = median(slopes);
      const start = median(offsets.map(([t,d])=>d-slope*t));
      if (offsets.filter(([t,d])=>Math.abs(d-start-slope*t)<3).length<20) return null;
      return [x+nx*start,y+ny*start,dx+nx*slope,dy+ny*slope];
    });
    if (edges.some(edge=>!edge)) {
      if (!front) return quad;
      // A glare spot can hide one edge. Retain its supplied endpoints and
      // still correct the remaining three edges independently.
      edges.forEach((line,i) => {
        if (line) return;
        const [x,y] = points[i], [u,v] = points[(i+1)%4];
        edges[i] = [x,y,u-x,v-y];
      });
    }
    const result = edges.map(([x,y,dx,dy],i) => {
      const [u,v,du,dv] = edges[(i+3)%4];
      const t = ((u-x)*dv-(v-y)*du)/(dx*dv-dy*du);
      return [(x+dx*t)/w,(y+dy*t)/h];
    });
    return valid(result) ? result : quad;
  }

  // Project a unit rectangle onto the four corners; invert the same transform
  // for the OCR markers. Sample just inside the edge to exclude surface pixels.
  function projection([a,b,c,d]) {
    const dx = a[0]-b[0]+c[0]-d[0], dy = a[1]-b[1]+c[1]-d[1];
    const bx = b[0]-c[0], by = b[1]-c[1], dx2 = d[0]-c[0], dy2 = d[1]-c[1];
    const det = bx*dy2 - by*dx2;
    const g = (dx*dy2-dy*dx2)/det, h = (bx*dy-by*dx)/det;
    const m = b[0]*(1+g)-a[0], n = d[0]*(1+h)-a[0];
    const p = b[1]*(1+g)-a[1], q = d[1]*(1+h)-a[1];
    const pad = -.004;
    return {
      a, m, n, p, q, g, h, pad,
      map(x,y) {
        const A = m-x*g, B = n-x*h, C = p-y*g, D = q-y*h;
        const denom = A*D-B*C;
        const u = ((x-a[0])*D-(y-a[1])*B)/denom;
        const v = ((y-a[1])*A-(x-a[0])*C)/denom;
        return [(u+pad)/(1+2*pad), (v+pad)/(1+2*pad)];
      },
    };
  }

  function enhance(ctx, w, h) {
    const soft = document.createElement('canvas');
    soft.width = w;
    soft.height = h;
    const blur = soft.getContext('2d');
    blur.filter = 'blur(1.2px)';
    blur.drawImage(ctx.canvas, 0, 0);
    const smooth = blur.getImageData(0, 0, w, h).data;
    const picture = ctx.getImageData(0, 0, w, h);
    const pixels = picture.data;
    // Raise shadowed paper toward white and sharpen existing strokes only.
    const light = document.createElement('canvas');
    light.width = 24;
    light.height = 16;
    const small = light.getContext('2d');
    small.imageSmoothingQuality = 'high';
    small.drawImage(ctx.canvas, 0, 0, 24, 16);
    blur.filter = 'none';
    blur.drawImage(light, 0, 0, w, h);
    const background = blur.getImageData(0, 0, w, h).data;
    for (let i = 0; i < pixels.length; i += 4) {
      const gain = Math.min(1.28, Math.max(1, 228 / Math.max(1, background[i+1])));
      for (let j = i; j < i+3; j++) {
        const detail = Math.max(-24, Math.min(24, (pixels[j]-smooth[j])*.55));
        pixels[j] = (pixels[j]*gain - 128)*1.09 + 128 + detail;
      }
    }
    ctx.putImageData(picture, 0, 0);
  }

  function render(image, quad, thumbnail) {
    if (!valid(quad)) return null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const iw = image.naturalWidth, ih = image.naturalHeight;
    {
      const src = document.createElement('canvas');
      const scale = Math.min(1, (thumbnail ? 880 : 3000) / Math.max(iw, ih));
      const sw = src.width = Math.round(iw*scale), sh = src.height = Math.round(ih*scale);
      const input = src.getContext('2d');
      input.drawImage(image, 0, 0, sw, sh);
      const raw = input.getImageData(0, 0, sw, sh).data;
      const w = canvas.width = thumbnail ? 400 : Math.min(2100, Math.max(850, sw));
      const hOut = canvas.height = Math.round(w / ratio);
      const result = ctx.createImageData(w, hOut);
      const out = result.data;
      const { a,m,n,p,q,g,h,pad,map } = projection(quad);
      canvas.mapPoint = map;
      for (let y = 0, i = 0; y < hOut; y++) {
        const v = (y+.5)/hOut*(1+2*pad)-pad;
        for (let x = 0; x < w; x++, i += 4) {
          const u = (x+.5)/w*(1+2*pad)-pad;
          const div = 1 + g*u + h*v;
          const sx = sw*(m*u+n*v+a[0])/div-.5, sy = sh*(p*u+q*v+a[1])/div-.5;
          if (sx < 0 || sy < 0 || sx >= sw-1 || sy >= sh-1) {
            out.fill(255, i, i+4);
            continue;
          }
          const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx-ix, fy = sy-iy;
          const off = (iy*sw+ix)*4;
          for (let j = 0; j < 3; j++) {
            const k = off+j, l = k+sw*4;
            out[i+j] = (1-fy)*((1-fx)*raw[k]+fx*raw[k+4]) + fy*((1-fx)*raw[l]+fx*raw[l+4]);
          }
          out[i+3] = 255;
        }
      }
      ctx.putImageData(result, 0, 0);
    }
    if (!thumbnail) enhance(ctx, canvas.width, canvas.height);
    // Remove the small triangles of table visible beyond physical card corners.
    ctx.globalCompositeOperation = 'destination-in';
    ctx.beginPath();
    ctx.roundRect(0, 0, canvas.width, canvas.height, canvas.height * .062);
    ctx.fill();
    return canvas;
  }
  function valid(points) {
    if (!Array.isArray(points) || points.length !== 4 ||
      !points.every(p => Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && v >= 0 && v <= 1))) return false;
    return points.every(([x,y], i) => {
      const [u,v] = points[(i+1)%4], [s,t] = points[(i+2)%4];
      return (u-x)*(t-y) - (v-y)*(s-x) > .025;
    });
  }
  // A printed rule or a shadow can look like the card outline. Compare all
  // four corners with the OCR outline before accepting a front-side crop.
  function frontCrop(image, local, hint, positions = {}) {
    const candidate = valid(hint) ? refine(image, hint, true) : null;
    if (!valid(local)) return candidate;
    const boxes = Object.values(positions || {}).filter(box => Array.isArray(box) && box.length === 4);
    // A real crop must contain every corner of every OCR field box, not just
    // the box centres: a table rule can leave the centre inside while the
    // printed value itself runs off the edge of the crop.
    const covers = quad => {
      if (!valid(quad)) return false;
      if (!boxes.length) return true;
      const { map } = projection(quad);
      const slack = .006;
      return boxes.every(([y1,x1,y2,x2]) => [[x1,y1],[x2,y1],[x2,y2],[x1,y2]].every(([x,y]) => {
        const [u,v] = map(x/1000, y/1000);
        return u >= -slack && u <= 1 + slack && v >= -slack && v <= 1 + slack;
      }));
    };
    if (!covers(candidate)) return local;
    const w = image.naturalWidth, h = image.naturalHeight;
    const physical = points => points.map(([x,y]) => [x*w,y*h]);
    const [a,b,c,d] = physical(candidate);
    const aspect = (distance(a,b)+distance(c,d))/(distance(a,d)+distance(b,c));
    if (aspect < 1.15 || aspect > 2.1) return local;
    const difference = Math.max(...physical(local).map((point,i) => distance(point,[a,b,c,d][i])));
    return !covers(local) || difference > distance(a,b)*.065 ? candidate : local;
  }
  window.CardScan = { detect, refine, render, projection, valid, frontCrop };
})();
