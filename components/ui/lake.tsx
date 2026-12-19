import { useId } from "react"

// Keep the irregular tree line deterministic across server rendering and hydration.
function Grove({ tree, count, height }: { tree: string; count: number; height: number }) {
  return Array.from({ length: count }, (_, i) => {
    const size = height * (0.35 + ((37 * i + i * i) % 29) / 44)
    return <use key={i} href={tree} transform={`translate(${i * height * 0.15} 0) scale(${size / 100})`} />
  })
}

/** A single ink landscape. The skyline is transparent so it can sit on any palette. */
export function Lake() {
  const id = useId()
  const tree = `#${id}-fir`
  const bat = `#${id}-bat`
  return (
    <svg viewBox="0 0 1440 300" fill="currentColor" aria-hidden="true" focusable="false">
      <defs>
        <path id={`${id}-fir`} d="M0-100 4-78 2-79 8-62 4-64 11-47 6-50 15-30 8-33 17-14 11-16 19-5 3-8 2 0H-2L-3-8-19-4-11-16-17-14-8-34-14-31-6-50-11-47-4-65-8-62-2-80-4-78Z" />
        <path id={`${id}-bat`} d="M-18-5Q-6-5 0 1 7-6 18-5 12-2 11 3 5 1 0 8-5 1-11 3-12-2-18-5" />
        <linearGradient id={`${id}-water`} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".11" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".41" />
        </linearGradient>
      </defs>
      <circle cx="966" cy="89" r="44" fill="var(--lake-moon)" />
      <g className="hidden dark:block" fill="var(--foreground)" opacity=".68">
        <circle cx="145" cy="46" r="1.6" /><circle cx="208" cy="20" r="1.1" />
        <circle cx="248" cy="45" r="1.4" /><circle cx="452" cy="52" r="1.1" />
        <circle cx="526" cy="107" r="1.6" /><circle cx="541" cy="136" r="1" />
        <circle cx="874" cy="88" r="1.2" /><circle cx="832" cy="117" r="1" />
        <circle cx="1116" cy="42" r="1.5" /><circle cx="1260" cy="67" r="1.6" />
        <circle cx="1178" cy="20" r="1" /><circle cx="1341" cy="40" r="1.3" />
      </g>
      <g opacity=".15">
        <path d="m162 72 74-3 33 1 78-11-35 9 85 2-51 3Zm911 18 87-8-25 6 134 3-79 2ZM844 131l42-3 18-4 68 3-57 4Z" />
      </g>
      <use href={bat} transform="translate(425 96) rotate(-16) scale(.93)" />
      <use href={bat} transform="translate(472 70) rotate(9) scale(.6)" />
      <use href={bat} transform="translate(497 100) rotate(-6) scale(.39)" />
      <path opacity=".16" d="M0 100 127 87 153 93 194 75 240 98 269 94 334 131 390 157 420 154 447 163 500 155 528 166 575 175 603 170 649 188 683 185 702 192 753 170 779 172 822 149 855 160 872 156 914 164 983 138 1009 148 1127 101 1199 124 1289 74 1357 91 1440 41V222H0Z" />
      <path opacity=".33" d="M0 89 44 68 62 72 79 54 113 74 128 72 166 97 189 109 212 107 253 126 288 129 341 165 387 175 429 167 492 183 531 180 563 191 602 192 668 211 770 202 821 191 846 193 917 171 953 176 1016 138 1047 143 1084 117 1105 113 1163 69 1181 83 1192 83 1231 101 1297 90 1367 95 1440 67V222H0Z" />
      <path fill="var(--lake-light)" opacity=".72" d="m1163 69-24 38-1-9-21 15 14-16-26 16Zm-79 48-19 26-5-2-21 18 8-16ZM79 54l21 34-13-9 7 14-32-21Zm49 18 14 17-12-5-12 8 2-9-8-9Z" />
      <path fill="var(--lake-ridge)" opacity=".55" d="M0 90 73 109 116 111 151 143 196 148 233 161 292 152 363 179 423 190 466 191 515 208 609 218 634 222H0ZM1440 59l-51 19-48 5-61 20-84 13-70 43-52 16-82 9-48 14-44 4-80 20h620Z" />
      <path d="M0 222h1440v78H0Z" fill={`url(#${id}-water)`} />
      <g fill="var(--lake-light)" opacity=".9">
        <path d="M403 232h279l-54 2h-87Zm347 8h246l-70 3Zm122-13h229l-161 3Zm-248 25h165l-71 3Zm192 17h232l-77 4Zm-470-3h230l-45 3Zm303 21h130l-27 3Zm-157-8h110l-54 2Z" />
      </g>
      <path opacity=".44" d="M372 242h184l-83 3Zm67 13h164l-78 2Zm179-15h102l-42 2Zm93 20h134l-72 2Zm-192 33h131l-35 2Zm393-40h154l-53 3Zm-136 28h87l-40 2Z" />
      <g fill="var(--lake-ridge)" opacity=".78">
        <path d="M0 114 83 143 134 151 202 184 239 180 289 197 382 209 429 224 565 231 343 234 0 260ZM1440 103l-81 16-91 51-111 19-31 16-97 7-79 15 490 18Z" />
        <g transform="translate(0 133) skewY(18)"><Grove tree={tree} height={43} count={31} /></g>
        <g transform="translate(181 182) skewY(11)"><Grove tree={tree} height={24} count={69} /></g>
        <g transform="translate(1040 218) skewY(-10)"><Grove tree={tree} height={27} count={63} /></g>
        <g transform="translate(1220 199) skewY(-21)"><Grove tree={tree} height={54} count={30} /></g>
      </g>
      <g fill="var(--lake-shore)">
        <path d="M0 184 96 193 159 214 222 217 277 233 361 243 396 250 326 255 298 262 343 267 409 287 485 292 531 300H0ZM1440 153l-52 15-79 52-66 3-41 20-83 9-46 10 131 6-39 10-137 9-90 13h502Z" />
        <g transform="translate(-5 187) skewY(10)"><Grove tree={tree} height={68} count={32} /></g>
        <g transform="translate(1142 259) skewY(-11)"><Grove tree={tree} height={55} count={41} /></g>
        <use href={tree} transform="translate(25 216) scale(1.65)" />
        <use href={tree} transform="translate(69 223) scale(1.22)" />
        <use href={tree} transform="translate(116 220) scale(.96)" />
        <use href={tree} transform="translate(1329 239) scale(1.06)" />
        <use href={tree} transform="translate(1376 205) scale(1.37)" />
        <use href={tree} transform="translate(1427 208) scale(1.94)" />
      </g>
      <path d="M698 227h29l-5 5h-19Zm14-3v-33l-13 33Zm2-27v27h11Z" />
      <path opacity=".52" d="m705 235 21 1-27 1ZM23 278l290-1-57 4Zm1166 6 129-4 70 2Z" />
    </svg>
  )
}
