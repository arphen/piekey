import { useContext } from "react";
import { romanNumeral } from "../core";
import { KeyContext, RomanContext } from "./keyContext";

// Split "Bm7b5" into root + quality so the quality can be set as a superscript, lead-sheet style.
// With Roman numerals on, the numeral (relative to the key) sits above the symbol.
export function ChordSymbol({ symbol }: { symbol: string }) {
  const key = useContext(KeyContext);
  const roman = useContext(RomanContext);
  const match = symbol.match(/^([A-G][#b]?)(.*)$/);
  if (!match) return <>{symbol}</>;
  const [, root, quality] = match;
  const pretty = quality.replace(/b(\d)/g, "♭$1").replace(/#(\d)/g, "♯$1").replace("maj7", "Δ7");
  const name = (
    <>
      <span className="chord-root">{root.replace("b", "♭").replace("#", "♯")}</span>
      {pretty ? <sup className="chord-qual">{pretty}</sup> : null}
    </>
  );
  const rn = roman && key ? romanNumeral(symbol, key.tonicPc) : null;
  if (!rn) return <span className="chord-sym">{name}</span>;
  return (
    <span className="chord-sym has-rn">
      <span className="chord-rn">
        {rn.numeral}
        {rn.quality ? <sup>{rn.quality}</sup> : null}
      </span>
      <span className="chord-name">{name}</span>
    </span>
  );
}
