/** The keyhole from the app icon, standing up. 364 wide and 496 tall. */
export const FIGURE = "M342 496 274.811 338.557A182 182 0 1 0 89.189 338.557L22 496Z"
// The same outline thrown on the floor by a light at the upper left.
const SHADOW = "M342 496L447 606L483 616L521 627L560 641L601 657L643 674L685 694L728 715L770 737L811 761L851 786L888 812L922 838L952 865L977 891L996 915L1009 939L1015 960L1012 978L1002 993L983 1004L957 1011L923 1013L883 1011L837 1004L787 993L734 978L679 960L624 939L570 915L518 891L469 865L423 838L382 812L345 786L312 761L285 737L263 715L245 694L232 674L224 657L220 641L220 627L224 616L232 606L22 496Z"

/** The same figure turned on a lathe, for places with a light in them. `id` names its shading. */
export function Pawn({ id, label, className }: { id: string; label?: string; className?: string }) {
  const named = label ? { role: "img", "aria-label": label } : { "aria-hidden": true }
  return <svg viewBox="0 0 364 496" focusable="false" className={className} {...named}>
    <defs>
      <radialGradient id={`${id}-head`} cx=".34" cy=".2" r=".92"><stop className="pawn-lit" /><stop offset=".3" className="pawn-skin" /><stop offset=".74" className="pawn-turn" /><stop offset="1" className="pawn-dark" /></radialGradient>
      <linearGradient id={`${id}-side`}><stop className="pawn-turn" /><stop offset=".26" className="pawn-skin" /><stop offset=".66" className="pawn-turn" /><stop offset="1" className="pawn-dark" /></linearGradient>
      <linearGradient id={`${id}-tuck`} x2="0" y2="1"><stop className="pawn-tuck" /><stop offset=".62" className="pawn-clear" /></linearGradient>
    </defs>
    <path id={`${id}-body`} d="M22 490 89 330H275L342 490C342 509 270 522 182 522S22 509 22 490Z" fill={`url(#${id}-side)`} />
    <path d="M22 490 89 330H275L342 490C342 509 270 522 182 522S22 509 22 490Z" fill={`url(#${id}-tuck)`} />
    <circle cx="182" cy="182" r="182" fill={`url(#${id}-head)`} />
  </svg>
}

/** Someone waiting on the floor of a page outside the messenger. */
export function Figure() {
  return <svg className="site-figure" viewBox="0 0 364 496" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="site-shadow" gradientUnits="userSpaceOnUse" x1="180" y1="496" x2="900" y2="1010"><stop className="shadow-near" /><stop offset="1" className="shadow-far" /></linearGradient>
      <radialGradient id="site-head" cx=".3" cy=".18" r=".95"><stop className="pawn-lit" /><stop offset=".3" className="pawn-skin" /><stop offset=".76" className="pawn-turn" /><stop offset="1" className="pawn-dark" /></radialGradient>
    </defs>
    <path className="site-shadow" fill="url(#site-shadow)" d={SHADOW} /><path fill="url(#site-head)" d={FIGURE} />
  </svg>
}
