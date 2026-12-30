export default function StudyArt() {
  return <svg className="study-art" viewBox="0 0 360 252" fill="none" aria-hidden="true">
    <ellipse cx="177" cy="220" rx="149" ry="13" fill="#0B594E" opacity=".13"/>
    <path d="M63 174C5 106 68 52 136 61c54 8 82-51 144-22 54 25 57 121 5 153z" fill="#A6DECA"/>
    <g strokeLinecap="round" strokeLinejoin="round">
      <path d="M69 148c-32-7-36-32-33-44 21 4 38 24 33 44m6-13c-7-33 5-48 16-54 7 16 4 41-16 54" fill="#348F76"/>
      <path d="M51 123l32 49m-10-15 10-55" stroke="#11675A" strokeWidth="3"/>
      <g transform="rotate(7 219 108)">
        <rect x="142" y="47" width="157" height="137" rx="17" fill="#0F5149"/>
        <rect x="137" y="43" width="157" height="134" rx="16" fill="#FFFDF5" stroke="#134E46" strokeWidth="3"/>
        <path d="M138 78V59a15 15 0 0 1 15-15h125a15 15 0 0 1 15 15v19z" fill="#14816C"/>
        <path d="M169 31v25m92-25v25" stroke="#154D46" strokeWidth="11"/>
        <path d="M167 32v22m92-22v22" stroke="#FFE0A4" strokeWidth="5"/>
        {[101, 126, 151].map(y => [161, 188, 215, 242, 269].map(x =>
          <rect key={x + '-' + y} x={x - 7} y={y - 7} width="14" height="14" rx="4" fill="#DCEBE1"/>))}
        <circle cx="242" cy="126" r="18" fill="#F9B654"/>
        <path d="m234 126 6 6 11-13" stroke="#124D45" strokeWidth="4"/>
      </g>
      <path d="M49 169h180v48H49a24 24 0 0 1 0-48Z" fill="#157863" stroke="#124D45" strokeWidth="3"/>
      <path d="M229 177c-5 10-5 22 0 32H50a16 16 0 1 1 0-32z" fill="#FFFDF5" stroke="#124D45" strokeWidth="3"/>
      <path d="M73 187h139m-159 12h103" stroke="#DDCFAD" strokeWidth="2"/>
      <path d="M169 190h21v37l-11-7-10 7z" fill="#F9B654" stroke="#124D45" strokeWidth="2.5"/>
      <g transform="rotate(-8 130 146)">
        <path d="M58 125h144a18 18 0 1 1 0 36H58z" fill="#F9B654" stroke="#124D45" strokeWidth="3"/>
        <path d="M59 131h136a12 12 0 0 1 0 24H59c5-8 5-16 0-24z" fill="#FFFDF5" stroke="#124D45" strokeWidth="2.5"/>
        <path d="M74 142h114" stroke="#DDCFAD" strokeWidth="2"/>
      </g>
      <path d="M269 179h47a11 11 0 0 1 0 22h-12" stroke="#124D45" strokeWidth="7"/>
      <path d="M250 168h55v28a21 21 0 0 1-21 21h-13a21 21 0 0 1-21-21z" fill="#87CEB6" stroke="#124D45" strokeWidth="3"/>
      <path d="M260 178v12" stroke="#FFFDF5" strokeWidth="4"/>
      <path d="m94 24 4 13 13 4-13 4-4 13-4-13-13-4 13-4zm223 64 3 9 9 3-9 3-3 9-3-9-9-3 9-3z" fill="#FFBB52"/>
      <path d="m46 57 7 10m-22 2 12 5" stroke="#31997D" strokeWidth="4"/>
    </g>
  </svg>
}
