import { useId } from "react";

/** Small vector hardware portraits. All status indicators live outside this illustration. */
export function DevicePortrait({platform,laptop}:{platform:string;laptop:boolean}) {
  const id = useId().replace(/\W/g,"");
  const paint=(key:string)=>"url(#"+id+key+")";
  return <svg className="device-portrait" viewBox="0 0 152 106" aria-hidden="true">
    <defs>
      <linearGradient id={id+"case"} x2=".23" y2="1">
        <stop stopColor="#c6ccda"/><stop offset=".34" stopColor="#7a859a"/><stop offset="1" stopColor="#3c4453"/>
      </linearGradient>
      <linearGradient id={id+"glass"} x2=".6" y2="1">
        <stop stopColor="#202942"/><stop offset=".6" stopColor="#384995"/><stop offset="1" stopColor="#141c3d"/>
      </linearGradient>
      <linearGradient id={id+"wave"} x1="0" y1="1" x2=".75" y2=".25">
        <stop stopColor="#3c71e9"/><stop offset=".52" stopColor="#91c0fd"/><stop offset="1" stopColor="#a69df9"/>
      </linearGradient>
      <radialGradient id={id+"shadow"}><stop stopColor="#080a0e" stopOpacity=".87"/><stop offset="1" stopColor="#080a0e" stopOpacity="0"/></radialGradient>
      <clipPath id={id+"panel"}><rect x="16" y="10" width="120" height="68" rx="3"/></clipPath>
    </defs>
    <ellipse cx="76" cy="96" rx="74" ry="9" fill={paint("shadow")}/>
    {platform === "linux" && !laptop ? <g>
      {[0,1,2].map(i=><g key={i} transform={"translate(19 "+(16+i*26)+")"}>
        <rect width="114" height="25" rx="4" fill={paint("case")}/>
        <rect x="1" y="1" width="112" height="23" rx="3" fill="#2a303c"/>
        <rect x="8" y="5" width="73" height="15" rx="2" fill="#161b22"/>
        {Array.from({length:13},(_,j)=><path key={j} d={"M"+(13+j*5.2)+" 8v9"} stroke="#484f60" strokeWidth="2"/>)}
        <circle cx="94" cy="12" r="2" fill="#8da2de"/><circle cx="102" cy="12" r="2" fill="#7a8191"/>
      </g>)}
    </g> : <g transform={laptop?"translate(0 6)":"translate(0 -1)"}>
      {!laptop && <path d="M66 76h20l2 16 13 3v2H51v-2l13-3z" fill={paint("case")}/>}
      <rect x="11" y="5" width="130" height="78" rx="7" fill={paint("case")}/>
      <rect x="12" y="6" width="128" height="76" rx="6" fill="#10131a"/>
      <g clipPath={"url(#"+id+"panel)"}>
        <rect width="144" height="82" fill={paint("glass")}/>
        <path d="M6 61C34 77 73 24 103 29S127 56 148 37V90H6Z" fill={paint("wave")}/>
        <path d="M7 63C54 79 58 28 101 34S117 83 147 44V91H7Z" fill="#414791"/>
        <path d="M4 77C53 62 72 14 120 54Q135 67 151 45V93H8Z" fill={paint("glass")}/>
        <path d="M15 82Q39 81 73 52T144 65" stroke={paint("wave")} strokeWidth="4" fill="none"/>
        <path d="M0 81Q49 87 79 52T151 61V90H0Z" fill={paint("glass")}/>
      </g>
      {laptop && <><path d="M11 83H141L151 87Q151 92 141 92H11Q1 92 1 87Z" fill={paint("case")}/>
        <path d="M1 87H151" stroke="#b5bed0"/><rect x="61" y="85" width="30" height="3" rx="1.5" fill="#4d566a"/></>}
    </g>}
  </svg>;
}
