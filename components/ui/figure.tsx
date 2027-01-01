/** The keyhole from the app icon, standing up. 364 wide and 496 tall. */
export const FIGURE = "M342 496 274.811 338.557A182 182 0 1 0 89.189 338.557L22 496Z"
// The same outline thrown on the floor by a light at the upper left.
const SHADOW = "M342 496L447 606L483 616L521 627L560 641L601 657L643 674L685 694L728 715L770 737L811 761L851 786L888 812L922 838L952 865L977 891L996 915L1009 939L1015 960L1012 978L1002 993L983 1004L957 1011L923 1013L883 1011L837 1004L787 993L734 978L679 960L624 939L570 915L518 891L469 865L423 838L382 812L345 786L312 761L285 737L263 715L245 694L232 674L224 657L220 641L220 627L224 616L232 606L22 496Z"

/** Someone waiting on the floor of a page outside the messenger. */
export function Figure() {
  return <svg className="site-figure" viewBox="0 0 364 496" aria-hidden="true" focusable="false"><path className="site-shadow" d={SHADOW} /><path d={FIGURE} /></svg>
}
