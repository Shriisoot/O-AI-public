// ════════════════════════════════════════════════════════════════════
// O-AI Vision — UI Understanding
// Spec: Volume 10 Ch7 (detect buttons/forms/menus/dialogs/icons + layout
// hierarchy; used by Browser/Desktop automation). V1 = heuristic STRUCTURING of
// detected regions (from OCR/a detector): classify each region by shape/text and
// build a containment hierarchy. A real detector is a provider seam (DIP).
// ════════════════════════════════════════════════════════════════════
'use strict';

const BUTTON_WORDS = /^(ok|cancel|submit|save|delete|close|next|back|continue|sign in|log ?in|log ?out|yes|no|apply|done|send|search|add|remove|edit|open)$/i;
const MENU_WORDS = /\b(file|edit|view|help|tools|settings|menu|options)\b/i;

function area(b) { return Math.max(0, (b.w || 0)) * Math.max(0, (b.h || 0)); }
function contains(outer, inner) {
  return inner.x >= outer.x && inner.y >= outer.y &&
    (inner.x + (inner.w || 0)) <= (outer.x + (outer.w || 0)) &&
    (inner.y + (inner.h || 0)) <= (outer.y + (outer.h || 0)) && area(inner) < area(outer);
}

function classify(region) {
  const text = String(region.text || '').trim();
  if (region.kind) return region.kind;                         // explicit wins
  const ar = (region.h ? (region.w || 0) / region.h : 0);
  if (text && BUTTON_WORDS.test(text)) return 'button';
  if (MENU_WORDS.test(text) && (region.w || 0) > 0 && ar > 3) return 'menu';
  if (/[:?]$/.test(text) || /name|email|password|search|address/i.test(text)) return 'field';
  if (!text && area(region) < 2500) return 'icon';            // small, textless
  if (area(region) > 200000) return 'dialog';                 // large container
  if (text) return 'text';
  return 'element';
}

class UIAnalyzer {
  /**
   * @param {{descriptor?, regions?:[{x,y,w,h,text?,kind?}], ocr?}} input
   * @returns {{ elements, hierarchy, count }}
   */
  analyze(input = {}) {
    let regions = input.regions || [];
    if (!regions.length && input.ocr && Array.isArray(input.ocr.blocks)) {
      regions = input.ocr.blocks.map(b => ({ x: (b.bbox && b.bbox.x0) || 0, y: (b.bbox && b.bbox.y0) || 0, w: b.bbox ? (b.bbox.x1 - b.bbox.x0) : 0, h: b.bbox ? (b.bbox.y1 - b.bbox.y0) : 0, text: b.text }));
    }
    const elements = regions.map((r, i) => ({ id: 'el' + i, type: classify(r), label: (r.text || '').trim(), bbox: { x: r.x || 0, y: r.y || 0, w: r.w || 0, h: r.h || 0 }, confidence: r.confidence != null ? r.confidence : 0.5 }));

    // containment hierarchy: each element's parent = smallest element containing it
    const hierarchy = [];
    for (const el of elements) {
      let parent = null;
      for (const cand of elements) { if (cand === el) continue; if (contains(cand.bbox, el.bbox) && (!parent || area(cand.bbox) < area(parent.bbox))) parent = cand; }
      el.parent = parent ? parent.id : null;
      if (!parent) hierarchy.push(el.id);
    }
    return { elements, hierarchy, count: elements.length };
  }
}

module.exports = { UIAnalyzer, classify };
