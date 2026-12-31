/** The only site that may show this page in a frame. Its wallet connects that way, in wagmi.ts. */
const SAFE_ORIGIN = "https://app.safe.global";
const SAFE_FRAME_KEY = "heartdapp.safe-frame";

/**
 * Stops other sites from putting this page in a frame, where they could trick people into clicking
 * its buttons. That is the job of the policy's frame-ancestors, but browsers ignore it in a <meta>
 * tag and GitHub Pages cannot send it as a header.
 *
 * Runs first in the page's head and stops the rest from loading, leaving a link that opens the page
 * by itself. A frame that blocks scripts gets past it, but nothing on the page works there. On
 * browsers without `location.ancestorOrigins` (Firefox), a Safe-verified flag in `sessionStorage`
 * preserves legitimate same-origin navigations inside Safe while clearing on any other host. The
 * content security policy in astro.config.ts allows exactly this text.
 */
export const FRAME_SCRIPT = `if(self!==top){let ok=false;try{if(location.ancestorOrigins){const o=[...location.ancestorOrigins];ok=o.length>0&&o.every(s=>s==="${SAFE_ORIGIN}")}else{const r=document.referrer?new URL(document.referrer).origin:"";if(r==="${SAFE_ORIGIN}"){ok=true;try{sessionStorage.setItem("${SAFE_FRAME_KEY}","1")}catch{}}else if(r&&r!=="null"&&r===location.origin){try{ok=sessionStorage.getItem("${SAFE_FRAME_KEY}")==="1"}catch{}}else{try{sessionStorage.removeItem("${SAFE_FRAME_KEY}")}catch{}}}}catch{}if(!ok){stop();document.documentElement.innerHTML='<a href="" target="_blank" rel="noopener">Heartdapp</a>'}}`;
