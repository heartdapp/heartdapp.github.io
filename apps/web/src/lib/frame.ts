/** The only site that may show this page in a frame. Its wallet connects that way, in wagmi.ts. */
const SAFE_ORIGIN = "https://app.safe.global";

/**
 * Stops other sites from putting this page in a frame, where they could trick people into clicking
 * its buttons. That is the job of the policy's frame-ancestors, but browsers ignore it in a <meta>
 * tag and GitHub Pages cannot send it as a header.
 *
 * Runs first in the page's head and stops the rest from loading, leaving a link that opens the page
 * by itself. A frame that blocks scripts gets past it, but nothing on the page works there. The
 * content security policy in astro.config.ts allows exactly this text.
 */
export const FRAME_SCRIPT = `if(self!==top){let o=[];try{o=location.ancestorOrigins?[...location.ancestorOrigins]:[new URL(document.referrer).origin]}catch{}if(!o.length||o.some(s=>s!=="${SAFE_ORIGIN}")){stop();document.documentElement.innerHTML='<a href="" target="_blank" rel="noopener">Heartican</a>'}}`;
