import { designCss, PHOTO_FRAME_CSS, type BrandDesign } from "@menu/core";

/**
 * Guest menu styles, ported from the approved mockup (design/guest-menu-mockup.template.html).
 * Colors and fonts are tokens at the top: the mockup's own (COLORS) until a brand saves a design,
 * then the brand's (designCss from @menu/core, same variable names). The script reads the
 * --*-ms timing tokens too.
 */
export const COLORS = `
:root {
  --bg: #F4F3F1; --surface: #FFFFFF; --ink: #1F1B18; --muted: #6E665F; --line: #E3DFDA;
  --ember: #9A7419; --ember-soft: #F5ECD4; --on-ember: #FFFFFF;
  --gold-fill: #C9A042; --on-gold-fill: #231F1C; --add-ink: #B88A12;
  --char: #231F1C; --on-char: #F5EEE6; --char-muted: #B9AEA3; --sold: #8A837C;
  --tile-a: #3A302A; --tile-b: #5B4536; --tile-glyph: #F2C9A8;
  --paper: #FFFDF7; --rule: #E9E2D4;
  --font-display: "Reem Kufi", "IBM Plex Sans Arabic", system-ui, sans-serif;
  --font-body: "IBM Plex Sans Arabic", system-ui, -apple-system, "Segoe UI", sans-serif;
  --radius: 14px;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #151311; --surface: #1F1C19; --ink: #F2EDE7; --muted: #A79E95; --line: #322D29;
    --ember: #D9B25A; --ember-soft: #352B19; --on-ember: #1A1408; --gold-fill: #D9B25A; --on-gold-fill: #1A1408; --add-ink: #E5BE5C;
    --char: #0D0C0B; --on-char: #F5EEE6; --char-muted: #A0958A; --sold: #8D857D;
    --tile-a: #2A2320; --tile-b: #45352B; --tile-glyph: #F0B48A;
    --paper: #26221E; --rule: #3A342E; color-scheme: dark;
  }
}`;

export const MOTION = `
:root {
  --swap-ease: cubic-bezier(.65,0,.35,1);
  --sheet-ease: cubic-bezier(.45,0,.2,1);
  --switch-out-ms: 720;  /* language switch: old language leaves */
  --switch-in-ms: 1080;  /* language switch: new language arrives */
  --toggle-time: 1.8s;   /* the language toggle highlight; matches out + in */
  --sheet-ms: 1300;      /* the Order sheet rising and falling */
  --dish-sheet-ms: 220;  /* a dish's sheet */
}`;

export const TOKENS = `${COLORS}${MOTION}`;

/** A brand's colors, fonts and shapes. The Add text is a shade between its two golds. */
const brandTokens = (design: BrandDesign) => `${designCss(design)}:root{--add-ink:color-mix(in srgb,var(--gold-fill) 60%,var(--ember))}`;

/** The page's whole stylesheet: the brand's design when it has one, the mockup's otherwise. */
export const cssFor = (design?: BrandDesign) => (design ? `${brandTokens(design)}${SHARED}` : CSS);

const BASE = `
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--font-body);font-size:15px;line-height:var(--line-height,1.5);-webkit-tap-highlight-color:transparent}
button{font:inherit;color:inherit;cursor:pointer}
:focus-visible{outline:2px solid var(--ember);outline-offset:2px}
.app{max-width:480px;margin-inline:auto;min-height:100vh;background:var(--bg);padding-bottom:68px;position:relative}
@media (min-width:520px){.app{box-shadow:0 0 0 1px var(--line)}}

.notice{background:repeating-linear-gradient(-45deg,var(--ember-soft) 0 10px,transparent 10px 20px),var(--bg);font-size:12px;padding:6px 16px;text-align:center;border-bottom:1px solid var(--line)}

.brand{background:linear-gradient(180deg,color-mix(in srgb,var(--char) 86%,#fff) 0%,var(--char) 70%);color:var(--on-char);padding:18px 16px 20px;box-shadow:0 10px 24px -14px rgba(0,0,0,.55);position:relative;z-index:1}
.brand-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.wordmark{margin-top:4px;display:flex;flex-direction:column;gap:2px;min-width:0}
.wordmark .ar{font-family:var(--font-display);font-size:34px;line-height:1.1;font-weight:700}
.wordmark .en{font-size:12px;letter-spacing:.32em;text-transform:uppercase;color:var(--char-muted);font-weight:600}
.skewer{margin-top:12px;width:100%;height:18px;display:block}
.menus{font-size:11.5px;color:var(--char-muted);text-align:right;margin-top:2px}
.branch{font-size:11.5px;color:var(--char-muted);opacity:.8;text-align:right;margin-top:6px;letter-spacing:.02em}

.lang{position:relative;isolation:isolate;display:inline-flex;border:1px solid rgba(255,255,255,.22);border-radius:999px;padding:3px;gap:2px;color:inherit;flex:none;text-decoration:none}
.lang .thumb{position:absolute;z-index:2;overflow:hidden;pointer-events:none;box-shadow:0 1px 3px rgba(0,0,0,.35);top:3px;bottom:3px;left:0;width:0;border-radius:999px;background:var(--on-char);transition:transform var(--toggle-time) var(--swap-ease),width var(--toggle-time) var(--swap-ease)}
.lang .thumb-in{position:absolute;top:0;left:0;display:inline-flex;gap:2px;padding-left:3px;transition:transform var(--toggle-time) var(--swap-ease)}
.lang .thumb-in .lopt{color:var(--char)}
.lang .lopt{position:relative;z-index:1;color:var(--char-muted);padding:5px 12px;border-radius:999px;font-size:13px;font-weight:600;white-space:nowrap}
/* without the script the active label is highlighted directly; with it the sliding thumb does that */
.lang>.lopt.on{background:var(--on-char);color:var(--char)}
.js .lang>.lopt.on{background:none;color:var(--char-muted)}

.nav{position:sticky;top:0;z-index:5;background:var(--bg);padding:10px 0 8px;border-bottom:1px solid var(--line)}
.search{position:relative;margin-inline:16px;display:flex;align-items:center;gap:8px;background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:0 12px;box-shadow:0 1px 2px rgba(0,0,0,.06),0 4px 12px -6px rgba(0,0,0,.2)}
.search svg{flex:none;color:var(--muted)}
.search input{flex:1;min-width:0;border:0;background:none;color:var(--ink);font:inherit;padding:11px 0;outline:none}
.search input::-webkit-search-cancel-button{display:none}
.search .ph-ghost{position:absolute;left:0;top:0;bottom:0;display:flex;align-items:center;white-space:nowrap;color:var(--muted);pointer-events:none;will-change:transform,opacity,filter}
.search .ic-ghost{position:absolute;left:0;top:calc(50% - 9px);pointer-events:none}
.search.morphing input::placeholder{color:transparent}
.search.morphing>svg:not(.ic-ghost){opacity:0}
.search .clear{border:0;background:none;color:var(--muted);padding:4px}
.chips{display:flex;gap:15px;overflow-x:auto;overflow-y:hidden;padding:10px 16px 8px;scrollbar-width:none;touch-action:pan-x;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;scroll-padding-inline:16px;-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 14px,#000 calc(100% - 14px),transparent 100%);mask-image:linear-gradient(90deg,transparent 0,#000 14px,#000 calc(100% - 14px),transparent 100%)}
.chips::-webkit-scrollbar{display:none}
.chip{flex:none;position:relative;border:1px solid transparent;background:none;color:var(--ink);border-radius:999px;padding:6px 10px;font-size:13.5px;font-weight:600;white-space:nowrap;transition:background .25s ease,color .25s ease,box-shadow .25s ease}
.chip:not([hidden])+.chip::before{content:"";position:absolute;inset-inline-start:-9.25px;top:28%;bottom:28%;width:1.5px;border-radius:1px;background:var(--muted);opacity:.45;transition:opacity .25s ease}
.chip[aria-current="true"]{background:var(--ink);color:var(--bg);border-color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.08),0 3px 6px -3px rgba(0,0,0,.18)}

main{padding:4px 16px 0}
.cat{scroll-margin-top:120px;padding-top:var(--section-gap,22px)}
.cat h2{font-family:var(--font-display);font-size:22px;font-weight:700;margin:0 0 2px;display:flex;align-items:baseline;justify-content:space-between;gap:8px;text-wrap:balance}
.dish{cursor:pointer;display:grid;grid-template-columns:minmax(0,1fr) 92px;gap:14px;padding:var(--dish-pad,14px) 0;border:0;border-bottom:1px solid var(--line);width:100%;background:none;text-align:start}
.cat .dish:last-child{border-bottom:0}
.dish-text{min-width:0}
.rolling main{clip-path:inset(0 -24px -40px -24px)}
.dish h3{margin:0;font-size:15.5px;font-weight:600;line-height:1.35}
.dish p{margin:4px 0 0;font-size:13px;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.price-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:2px 8px;margin-top:4px}
.price-row .price{min-width:0;margin-top:0}
.price-row .price>span:not(.tag),.price-row .price>s{white-space:nowrap}
.acts{display:inline-flex;align-items:center;gap:12px;flex:none;margin-inline-start:auto}
.dish:not(.is-sold) .price-row{min-height:30px}
.qadd{flex:none;display:inline-flex;align-items:center;justify-content:flex-end;gap:4px;height:30px;padding:0;border:0;background:none;color:var(--add-ink);font-size:14.5px;font-weight:700;transition:transform .18s ease}
.qadd svg,.qrm svg{width:15px;height:15px;transform:translateY(-1px)}
.qrm{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;margin-inline-end:-6px;padding:0;border:0;background:none;color:var(--muted);transition:transform .18s ease}
.qrm:active{transform:scale(.88)}
.qadd:active{transform:scale(.88)}
.qadd.done{animation:qpop .5s cubic-bezier(.2,.85,.25,1)}
@keyframes qpop{40%{transform:scale(1.08)}}
@media (prefers-reduced-motion:reduce){.qadd.done{animation:none}}
.price{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 8px;margin-top:8px;font-variant-numeric:tabular-nums;font-weight:700;font-size:14.5px}
.price .was{color:var(--muted);font-weight:400;font-size:13px}
.price .now{color:var(--ember)}
.price .from{color:var(--muted);font-weight:400;font-size:12.5px}
.tag{font-size:11px;font-weight:700;padding:2px 7px;border-radius:5px;background:var(--ember-soft);color:var(--ember);letter-spacing:.02em}
.tag.sold{background:var(--line);color:var(--sold)}
.tag.b-spicy{background:color-mix(in srgb,#C2410C 14%,var(--surface));color:color-mix(in srgb,#C2410C 80%,var(--ink))}
.tag.diet{background:none;color:var(--muted);box-shadow:inset 0 0 0 1px var(--line)}
.diets{display:flex;align-items:center;gap:6px;overflow-x:auto;scrollbar-width:none;padding:8px 16px 0;font-size:12.5px}
.diets:empty{display:none}
.diets .lbl{color:var(--muted);flex:none}
.diet-chip{flex:none;border:1px solid var(--line);background:var(--surface);color:var(--ink);border-radius:999px;padding:3px 11px;font:inherit;font-weight:600}
.diet-chip[aria-pressed="true"]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.dish.is-sold h3,.dish.is-sold .price{color:var(--sold)}
.dish.is-sold .tile{filter:grayscale(1);opacity:.55}
.tile{width:92px;height:92px;border-radius:12px;background:radial-gradient(120% 90% at 30% 20%,var(--tile-b),var(--tile-a));display:grid;place-items:center;color:var(--tile-glyph);position:relative;max-width:100%;overflow:hidden;box-shadow:inset 0 1px 0 rgba(255,255,255,.14),inset 0 -14px 22px rgba(0,0,0,.28),0 2px 3px rgba(0,0,0,.12),0 10px 18px -8px rgba(0,0,0,.45)}
.tile svg{width:40px;height:40px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))}
.tile img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.saved-mark{position:absolute;top:6px;inset-inline-end:6px;min-width:22px;height:22px;padding:0 6px;border-radius:11px;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1;box-shadow:0 2px 5px rgba(0,0,0,.35);background:var(--ember);color:var(--on-ember);display:grid;place-items:center}
/* the count flips like a rolodex card */
.saved-mark{overflow:hidden;perspective:80px}
.saved-mark b{display:block;font-weight:inherit}
.saved-mark b+b{position:absolute;inset:0;display:grid;place-items:center}
.empty{text-align:center;padding:40px 12px;color:var(--muted)}
.empty strong{display:block;color:var(--ink);font-size:16px;margin-bottom:4px}
.closed{text-align:center;padding:48px 20px 24px;color:var(--muted)}
.closed svg{width:52px;height:52px;color:var(--ember)}
.closed strong{display:block;color:var(--ink);font:700 19px/1.3 var(--font-display);margin:10px 0 4px}
.ctas{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:18px}
.cta{padding:11px 18px;border-radius:var(--button-radius,999px);background:var(--ink);color:var(--bg);font-weight:600;text-decoration:none}
body:has(.closed) .nav,.no-search .search,.no-order :is(.qadd,.qrm,.saved-mark,.tabbar,.sheet .row){display:none!important}.no-favs :is(.fav,.favchip,.favnote),.no-diets .diets,.no-lang .lang{display:none!important}
.fav{border:0;background:none;padding:4px;color:var(--muted);fill:none;display:flex}
.fav[aria-pressed=true],.favchip{color:var(--ember);fill:currentColor}
.favchip[aria-pressed=true]{background:var(--ink);color:var(--bg)}
.favs .dish:not(.is-fav),.favs .cat:not(:has(.is-fav)){display:none}
.favnote{margin:12px 16px 0;font-size:12.5px;color:var(--muted)}
.info{margin:24px 16px 0;padding:14px 16px;border-radius:var(--radius);background:var(--surface);border:1px solid var(--line);display:grid;gap:8px;font-size:13px}.info-row{display:flex;gap:10px;flex-wrap:wrap}.info-k{color:var(--muted);min-width:6.5em}.info-v{flex:1;min-width:0}.info-pass{font-weight:600;user-select:all}.info-note{margin:0;color:var(--muted);font-size:12px}.info-links{display:flex;flex-wrap:wrap;gap:6px 14px}.lnk{display:inline-flex;align-items:center;gap:6px;color:inherit;text-decoration:none}.lnk svg{flex:none;color:var(--ember)}.info-links.icons{gap:6px}.info-links.icons .lnk{width:36px;height:36px;justify-content:center;border-radius:50%;background:var(--bg)}.info-links.icons .lnk-t{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}#links{margin-top:12px}html:lang(ar) #links [lang=en],html:lang(en) #links [lang=ar]{display:none}.foot{padding:28px 16px 8px;font-size:12px;color:var(--muted);display:grid;gap:4px;text-align:center}
.offline{display:inline-flex;justify-self:center;gap:6px;align-items:center;background:var(--ember-soft);color:var(--ember);border-radius:999px;padding:3px 10px;font-weight:600}

/* bottom bar: a slim gold strip with the Order button raised above the page. The shadow sits on the
   strip, not the whole bar, so iOS Safari doesn't clip the button's own shadow to the filter's box. */
.tabbar{position:fixed;bottom:0;left:0;right:0;z-index:7;pointer-events:none}
.tabbar .bar{display:grid;grid-template-columns:1fr 112px 1fr;align-items:end;filter:drop-shadow(0 -1px 3px rgba(0,0,0,.12))}
.tabbar .side{height:14px;background:var(--gold-fill)}
.tabbar .hump{display:block;width:112px;height:30px}
.tabbar .safe{height:env(safe-area-inset-bottom,0px);background:var(--gold-fill)}
.orderbtn{pointer-events:auto;position:absolute;left:50%;bottom:calc(3px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);width:50px;height:50px;border-radius:50%;border:0;background:var(--gold-fill);color:var(--on-gold-fill);display:grid;place-items:center;box-shadow:0 0 0 1px rgba(0,0,0,.08),0 1px 2px rgba(0,0,0,.16),0 3px 8px rgba(0,0,0,.2);transition:transform calc(var(--sheet-ms) * 1ms) var(--sheet-ease)}
.orderbtn.small{transform:translateX(-50%) scale(.74)}
.orderbtn svg{width:24px;height:24px}
.orderbtn .badge{position:absolute;top:-6px;right:-6px;min-width:20px;height:20px;padding:0 5px;border-radius:10px;background:var(--surface);color:var(--ink);font-size:11.5px;font-weight:700;display:grid;place-items:center;box-shadow:0 0 0 2px var(--gold-fill),0 1px 3px rgba(0,0,0,.3);transition:transform .6s cubic-bezier(.34,1.4,.64,1),opacity .4s}
.orderbtn.small .badge{transform:scale(0);opacity:0;transition:transform .45s cubic-bezier(.5,0,.75,0),opacity .45s}
.orderbtn.bump svg{animation:bump .35s ease-out}
@keyframes bump{40%{transform:scale(1.25)}}

/* the Order, drawn as a guest check */
.check{background:var(--paper);border-radius:4px;padding:18px 16px 14px;margin-top:6px;position:relative}
.check::before,.check::after{content:"";position:absolute;inset-inline:0;height:8px;background:radial-gradient(circle at 6px 0,var(--surface) 4px,transparent 4.5px) 0 0/12px 8px repeat-x}
.check::before{top:0}
.check::after{bottom:0;transform:scaleY(-1)}
.check-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;border-bottom:2px solid var(--ink);padding-bottom:6px;font-size:12px;color:var(--muted);letter-spacing:.04em}
.check-head strong{font-family:var(--font-display);font-size:20px;color:var(--ink);letter-spacing:0}
.line{display:grid;grid-template-columns:34px minmax(0,1fr) auto;gap:4px 10px;padding:10px 0;border-bottom:1px dashed var(--rule);align-items:start}
.line .q{font-weight:700;color:var(--ember);font-variant-numeric:tabular-nums;font-size:16px}
.line h3{margin:0;font-size:15px;font-weight:600}
.line .det{font-size:13px;color:var(--muted)}
.line .amt{font-variant-numeric:tabular-nums;font-size:13.5px;white-space:nowrap}
.line.gone h3,.line.gone .amt{color:var(--sold);text-decoration:line-through}
.line .ctrls{grid-column:2/-1;display:flex;align-items:center;gap:12px;margin-top:4px}
.line .stepper button{width:32px;height:32px;font-size:17px}
.line .rm{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 11px;border:1px solid var(--line);border-radius:10px;background:var(--surface);color:var(--muted);font-size:12.5px;font-weight:600;transition:transform .15s ease,color .15s ease}
.line .rm svg{width:15px;height:15px}
.line .rm:active{transform:scale(.94);color:var(--ink)}
.check .empty{padding:30px 8px 24px}
.est{display:flex;justify-content:space-between;padding:12px 0 2px;font-variant-numeric:tabular-nums;border-top:2px solid var(--ink);margin-top:6px}
.est span:first-child{color:var(--muted)}

/* sheets */
.scrim{position:fixed;inset:0;z-index:10;background:rgba(10,8,7,.5);display:flex;align-items:flex-end;justify-content:center}
.sheet{background:var(--surface);color:var(--ink);width:100%;max-width:480px;max-height:92vh;border-radius:20px 20px 0 0;overflow-y:auto;overscroll-behavior:contain;padding:8px 16px calc(16px + env(safe-area-inset-bottom,0px));animation:up calc(var(--dish-sheet-ms) * 1ms) ease-out;box-shadow:0 -10px 30px rgba(0,0,0,.25)}
.sheet.static{animation:none}
@keyframes up{from{transform:translateY(24px);opacity:.6}}
/* the Order sheet rises out of the bottom edge, underneath the bottom bar */
.scrim.under{z-index:6;animation:fadein calc(var(--sheet-ms) * 1ms) var(--sheet-ease)}
.scrim.under .sheet{max-height:calc(88vh - 40px);padding-bottom:0;animation:rise calc(var(--sheet-ms) * 1ms) var(--sheet-ease)}
.scrim.under .sheet.static{animation:none}
.scrim.under .sheet{scrollbar-width:none}
.scrim.under .sheet::-webkit-scrollbar{display:none}
@keyframes rise{from{transform:translateY(100%)}}
@keyframes fadein{from{background:rgba(10,8,7,0)}}
.grab{width:40px;height:4px;border-radius:2px;background:var(--line);margin:4px auto 10px}
.sheet-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.sheet h2{font-family:var(--font-display);font-weight:600;font-size:24px;line-height:1.25;margin:0;text-wrap:balance;display:flex;align-items:center;gap:8px}
.x{border:0;background:var(--bg);width:34px;height:34px;border-radius:50%;flex:none;display:grid;place-items:center}
.hero-tile{width:100%;height:170px;border-radius:14px;margin:12px 0}
.hero-tile svg{width:64px;height:64px}
.desc{color:var(--muted);margin:6px 0 12px}
.group{margin-top:16px}
.group h4{margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:600}
[dir="rtl"] .group h4{text-transform:none;letter-spacing:0;font-size:14px}
.opts{display:flex;flex-wrap:wrap;gap:8px}
.opt{border:1px solid var(--line);background:var(--bg);border-radius:10px;padding:8px 12px;font-size:14px;display:inline-flex;gap:8px;align-items:baseline}
.opt[aria-pressed="true"]{border-color:var(--ember);background:var(--ember-soft);color:var(--ink);box-shadow:inset 0 0 0 1px var(--ember)}
.opt small{color:var(--muted);font-variant-numeric:tabular-nums}
.opt:disabled{opacity:.5}
.group h4 small{font-size:12px;text-transform:none;letter-spacing:0;font-weight:500;margin-inline-start:6px}
.row{display:flex;align-items:center;gap:12px;margin-top:18px}
.stepper{display:inline-flex;align-items:center;border:1px solid var(--line);border-radius:12px}
.stepper button{border:0;background:none;width:40px;height:44px;font-size:20px}
.stepper span{min-width:26px;text-align:center;font-weight:600;font-variant-numeric:tabular-nums}
.primary{flex:1;border:0;border-radius:12px;background:var(--gold-fill);color:var(--on-gold-fill);padding:13px 16px;font-weight:700;display:inline-flex;justify-content:center;align-items:center;gap:8px}
.primary:disabled{background:var(--line);color:var(--sold);cursor:not-allowed}
.ghost{border:1px solid var(--line);background:none;border-radius:12px;padding:12px 14px;font-weight:600}
.hint{font-size:12px;color:var(--muted);margin-top:10px;text-align:center}
/* solid down to the bar, so the check never shows below it */
.order-foot{position:sticky;bottom:0;z-index:1;background:var(--surface);padding-top:10px;margin-top:4px;padding-bottom:calc(30px + env(safe-area-inset-bottom,0px))}
.order-foot .waiter-btn{width:100%;margin-bottom:10px;font-size:16px}
.waiter{position:fixed;inset:0;z-index:60;overflow-y:auto;background:var(--surface);color:var(--ink);padding:max(16px,env(safe-area-inset-top,0px)) 20px calc(24px + env(safe-area-inset-bottom,0px))}
.waiter-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-bottom:12px;border-bottom:2px solid var(--ink)}
.waiter-head strong{font-size:18px}
.waiter-head .primary{flex:none;min-width:88px}
.waiter ol{list-style:none;margin:0;padding:0}
.waiter li{display:flex;gap:14px;align-items:baseline;padding:16px 0;border-bottom:1px solid var(--line)}
.waiter .wq{flex:none;min-width:2.4ch;font-size:30px;font-weight:800;font-variant-numeric:tabular-nums}
.waiter li strong{display:block;font-size:28px;line-height:1.2}
.waiter li small{display:block;font-size:18px;color:var(--muted);margin-top:2px}
.waiter .wd{display:block;font-size:19px;margin-top:6px}
.waiter-hint{color:var(--muted);font-size:14px;text-align:center;margin:18px 0 0}
.order-foot button{transition:transform .15s ease,filter .15s ease}
.order-foot button:active{transform:scale(.96);filter:brightness(.94)}
.scrim.under .sheet>.empty{padding-bottom:calc(70px + env(safe-area-inset-bottom,0px))}
.notched{--notch:radial-gradient(circle 26px at 50% calc(100% + 2px),transparent 25px,#000 26px);-webkit-mask:var(--notch);mask:var(--notch)}
.notch-wrap{display:block;filter:drop-shadow(0 0 .6px rgba(0,0,0,.35)) drop-shadow(0 3px 6px rgba(0,0,0,.14))}
.order-foot .ghost.notched{width:100%;padding:12px 14px 26px;border:0;background:var(--ember-soft);color:var(--ink)}
.confirm{padding:12px 12px 28px;border-radius:12px;background:var(--ember-soft);display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;font-size:14px}

@media (prefers-reduced-motion:reduce){
  .lang .thumb,.lang .thumb-in,.orderbtn,.orderbtn .badge{transition:none}
  .orderbtn.bump svg,.sheet,.scrim.under,.scrim.under .sheet{animation:none}
}

/* ---------- brand design: page background, logo, banners and layouts ---------- */
.app{background:var(--page-image,none) center/cover no-repeat fixed,var(--bg)}
.paper .app{background:radial-gradient(rgb(0 0 0/.035) 1px,transparent 1px) 0 0/6px 6px,var(--bg)}
.primary,.ghost{border-radius:var(--button-radius,12px)}
.dish-text{zoom:var(--type-scale,1)}.cat h2{zoom:calc(var(--type-scale,1)*var(--heading-scale,1))}.sheet h2{zoom:var(--heading-scale,1)}
.wordmark{flex:1;align-items:var(--logo-align,flex-start)}.wordmark .logo{display:block;max-height:var(--logo-height,52px);max-width:min(240px,100%);object-fit:contain;padding:var(--logo-pad,0);box-sizing:content-box}.wordmark .logo.l{display:var(--logo-light,block)}.wordmark .logo.d{display:var(--logo-dark,none)}.wordmark .logo~.ar{margin-top:6px}

/* promo carousel */
.promos{padding:16px 16px 4px}
.track{display:flex;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;gap:10px;scrollbar-width:none;padding:2px 0 14px;margin-bottom:-10px}
.track::-webkit-scrollbar{display:none}
.promo{flex:0 0 100%;scroll-snap-align:start;border:0;text-align:start;border-radius:var(--radius);padding:16px;min-height:118px;display:flex;flex-direction:column;justify-content:space-between;gap:10px;background:var(--gold-fill) center/cover no-repeat;color:var(--on-gold-fill);position:relative;overflow:hidden;box-shadow:inset 0 1px 0 rgba(255,255,255,.28),inset 0 -2px 0 rgba(0,0,0,.1),0 2px 4px rgba(0,0,0,.14),0 10px 18px -8px rgba(0,0,0,.4)}
.promo::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(155deg,rgba(255,255,255,.2),transparent 42%,rgba(0,0,0,.14))}
.promo.s-deep{background-color:var(--char);color:var(--on-char)}
.promo.s-warm{background-color:var(--tile-b);color:#FFF4EA}
.promo.has-img{color:#FFF}
.promo.has-img::after{background:linear-gradient(0deg,rgba(0,0,0,.62),rgba(0,0,0,.12) 70%)}
.promo>span{position:relative;z-index:1}
.promo .kicker{font-size:12px;font-weight:600;opacity:.85;letter-spacing:.04em}
.promo .headline{font-family:var(--font-display);font-size:23px;line-height:1.2;font-weight:700;text-wrap:balance;max-width:78%}
.promo .meta{font-size:12.5px;opacity:.9}
.promo .big{position:absolute;inset-inline-end:14px;top:12px;font-family:var(--font-display);font-size:44px;font-weight:700;opacity:.9;line-height:1}
.dots{position:relative;display:flex;justify-content:center;gap:12px;padding-top:10px}
.dots span{width:6px;height:6px;border-radius:3px;background:var(--line)}
html:not(.js) .dots span.on{background:var(--ember)}
/* one gold pill glides between the dots (and across the bar when the language flips) */
.dots .pill{display:none;position:absolute;top:10px;left:0;width:18px;height:6px;border-radius:3px;background:var(--ember);transition:transform .35s cubic-bezier(.3,.7,.3,1)}
.js .dots .pill{display:block}
.dish.glow{animation:glow 1.6s ease-out}
@keyframes glow{0%,30%{background:var(--ember-soft)}}

/* dishes as a two-column grid, or text only */
.cards-grid .cat{display:grid;grid-template-columns:1fr 1fr;gap:12px;align-items:start}
.cards-grid .cat>h2,.cards-grid .cat>.cover{grid-column:1/-1}
.cards-grid .dish{grid-template-columns:1fr;gap:8px;padding:0 0 12px;border-bottom:0}
.cards-grid .dish .tile{order:-1;width:100%;height:auto;aspect-ratio:4/3}
.cards-grid .dish p{-webkit-line-clamp:3}
.cards-compact .dish{grid-template-columns:minmax(0,1fr)}
.cards-compact .dish .tile{display:none}

/* sections as cards, or under a cover image */
.secs-cards .cat{background:var(--surface);border-radius:var(--radius);padding:16px 14px 6px;margin-top:14px;box-shadow:var(--shadow,0 4px 14px rgba(31,27,24,.08))}
.cover{height:120px;border-radius:var(--radius);background:var(--tile-b) center/cover no-repeat;display:flex;align-items:flex-end;padding:12px 14px;margin-bottom:6px;position:relative;overflow:hidden}
.cover::after{content:"";position:absolute;inset:0;background:linear-gradient(0deg,rgba(0,0,0,.6),transparent 70%)}
.cover h2{position:relative;z-index:1;color:#FFF;margin:0}
@media (prefers-reduced-motion:reduce){.dots .pill{transition:none}.dish.glow{animation:none}}

/* component styles from Menu Design (classes on <html>; none of them is set by default) */
.c-photo-large .cards-list .dish{grid-template-columns:minmax(0,1fr);gap:10px}
.c-ratio-square{--photo-ratio:1}.c-ratio-43{--photo-ratio:4/3}.c-ratio-wide{--photo-ratio:16/9}
html[class*="c-ratio-"] main .dish .tile{height:auto;aspect-ratio:var(--photo-ratio)}
.c-photo-large .cards-list .dish .tile{order:-1;width:100%;height:auto;aspect-ratio:var(--photo-ratio,4/3)}
.c-fit-contain .tile img:not(.fr){object-fit:contain;background:var(--surface)}
.c-ph-plain .tile>svg{display:none}
.c-nav-tabs .chips{gap:2px}
.c-nav-tabs .chip{border:0;border-radius:0;padding:6px 10px 9px}
.c-nav-tabs .chip::before{display:none}
.c-nav-tabs .chip[aria-current="true"]{background:none;color:var(--ink);box-shadow:inset 0 -2px 0 var(--ember)}
.c-unstick .nav{position:static}
.c-unstick .cat{scroll-margin-top:12px}
.c-price-beside .dish-text{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;align-items:baseline}
.c-price-beside .dish-text>h3{grid-area:1/1}
.c-price-beside .dish-text>p{grid-area:2/1/3/3}
.c-price-beside .price-row{display:contents}
.c-price-beside .price{grid-area:1/2;justify-content:flex-end;text-align:end;max-width:11em}
.c-price-beside .acts{grid-area:3/1/4/3;justify-self:end}
.c-sold-label .dish.is-sold h3,.c-sold-label .dish.is-sold .price,.c-sold-crossed .dish.is-sold h3{color:var(--ink)}
.c-sold-label .dish.is-sold .tile,.c-sold-crossed .dish.is-sold .tile{filter:none;opacity:1}
.c-sold-label .tag.sold,.c-sold-crossed .tag.sold,.c-sold-overlay .tag.sold{background:var(--ink);color:var(--bg)}
.c-sold-crossed .dish.is-sold .price>:not(.tag){text-decoration:line-through}
.c-sold-overlay .dish.is-sold .tile{filter:none;opacity:1}
.c-sold-overlay .dish.is-sold .tile::after{content:"Sold out";position:absolute;inset:0;display:grid;place-items:center;background:rgba(20,17,15,.62);color:#F5EEE6;font-size:13px;font-weight:700;letter-spacing:.04em}
.c-sold-overlay:lang(ar) .dish.is-sold .tile::after{content:"نفد"}
`;
/** Comments and line breaks taken out once, at startup: about half a kilobyte off every page. */
const tidy = (css: string) =>
  css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/([{};,])\s*\n\s*/g, "$1")
    .replace(/[ \t]*\n\s*/g, "\n");

export const CSS = tidy(`${TOKENS}${BASE}${PHOTO_FRAME_CSS}`);
const SHARED = tidy(`${MOTION}${BASE}${PHOTO_FRAME_CSS}`);
