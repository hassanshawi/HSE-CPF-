/*!
 * declutter.js — تباعد تلقائي للأيقونات (عرض فقط، لا يغيّر أي بيانات)
 * يعمل مع أي مكتبة خرائط (Leaflet / Mapbox / OpenLayers / Canvas).
 *
 * الاستخدام:
 *   const out = Declutter.layout(items, { size: 28, gap: 4, zoom: map.getZoom() });
 *   // items = [{ id, x, y }]   (x,y = إحداثيات الشاشة بالبكسل لموقع المعدة الحقيقي)
 *   // out   = { id: { x, y, dx, dy, moved } }  (موضع العرض الجديد)
 *   // ارسم الأيقونة عند out[id].x/y، وإن كان moved=true ارسم خطاً رفيعاً
 *   // من (items.x, items.y) إلى (out.x, out.y).
 */
(function (root) {
  function iconSize(base, zoom, minZoom, maxZoom) {
    // حجم الأيقونة يتدرج مع التكبير: صغير عند التصغير، كامل عند التكبير
    if (zoom == null) return base;
    var lo = minZoom == null ? 15 : minZoom, hi = maxZoom == null ? 19 : maxZoom;
    var t = Math.max(0, Math.min(1, (zoom - lo) / (hi - lo)));
    return base * (0.65 + 0.35 * t);
  }

  function layout(items, opts) {
    opts = opts || {};
    var size = iconSize(opts.size || 28, opts.zoom, opts.minZoom, opts.maxZoom);
    var gap = opts.gap == null ? 4 : opts.gap;
    var minDist = opts.minDist || (size + gap); // أقل مسافة بين مركزي أيقونتين
    var bounds = opts.bounds || null;        // [minX, minY, maxX, maxY]
    var maxMove = opts.maxMove || minDist * 3; // أقصى إزاحة عن الموقع الحقيقي
    var iters = opts.iterations || 40;
    var obs = opts.obstacles || [], obsDist = opts.obstacleDist || minDist / 2;
    var pull = opts.pull == null ? 0.04 : opts.pull; // شدّ خفيف نحو الموقع الحقيقي

    // ترتيب ثابت حتى لا تقفز الأيقونات بين رسمة وأخرى
    var pts = items.slice().sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; })
      .map(function (it, i) {
        // إزاحة بسيطة جداً للنقاط المتطابقة تماماً كي يمكن فصلها
        var a = i * 2.399963; // الزاوية الذهبية
        return { id: it.id, ox: it.x, oy: it.y, x: it.x + Math.cos(a) * 0.01, y: it.y + Math.sin(a) * 0.01 };
      });

    for (var k = 0; k < iters; k++) {
      var moved = false, cell = minDist, grid = {};
      pts.forEach(function (p, i) {
        var key = Math.floor(p.x / cell) + "," + Math.floor(p.y / cell);
        (grid[key] = grid[key] || []).push(i);
      });
      var fx = pts.map(function () { return 0; }), fy = fx.slice();

      pts.forEach(function (p, i) {
        var cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell);
        for (var gx = cx - 1; gx <= cx + 1; gx++) for (var gy = cy - 1; gy <= cy + 1; gy++) {
          var bucket = grid[gx + "," + gy]; if (!bucket) continue;
          bucket.forEach(function (j) {
            if (j <= i) return;
            var q = pts[j], dx = q.x - p.x, dy = q.y - p.y, d = Math.sqrt(dx * dx + dy * dy);
            if (d >= minDist) return;
            if (d < 1e-6) { dx = 1; dy = 0; d = 1; }
            var push = (minDist - d) / 2, ux = dx / d, uy = dy / d;
            fx[i] -= ux * push; fy[i] -= uy * push; fx[j] += ux * push; fy[j] += uy * push;
            moved = true;
          });
        }
      });

      // ابتعاد الأيقونة عن نقاط المواقع الدقيقة (الدوائر البيضاء) الخاصة بغيرها
      pts.forEach(function (p, i) {
        for (var o = 0; o < obs.length; o++) {
          if (obs[o].id === p.id) continue;
          var ox = p.x - obs[o].x, oy = p.y - obs[o].y, od = Math.sqrt(ox * ox + oy * oy);
          var rr = obs[o].r || obsDist;
          if (od >= rr) continue;
          if (od < 1e-6) { ox = 1; oy = 0; od = 1; }
          fx[i] += ox / od * (rr - od); fy[i] += oy / od * (rr - od); moved = true;
        }
      });

      pts.forEach(function (p, i) {
        p.x += fx[i] + (p.ox - p.x) * pull;
        p.y += fy[i] + (p.oy - p.y) * pull;
        if (bounds) { p.x = Math.max(bounds[0], Math.min(bounds[2], p.x)); p.y = Math.max(bounds[1], Math.min(bounds[3], p.y)); }
        // حد أقصى للإزاحة
        var dx = p.x - p.ox, dy = p.y - p.oy, d = Math.sqrt(dx * dx + dy * dy);
        if (d > maxMove) { p.x = p.ox + dx / d * maxMove; p.y = p.oy + dy / d * maxMove; }
      });
      if (!moved) break;
    }

    var out = {};
    pts.forEach(function (p) {
      var dx = p.x - p.ox, dy = p.y - p.oy;
      var isMoved = Math.sqrt(dx * dx + dy * dy) > 2;
      out[p.id] = { x: isMoved ? p.x : p.ox, y: isMoved ? p.y : p.oy, dx: dx, dy: dy, moved: isMoved, size: size };
    });
    return out;
  }

  var api = { layout: layout, iconSize: iconSize };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Declutter = api;
})(typeof window !== "undefined" ? window : this);
