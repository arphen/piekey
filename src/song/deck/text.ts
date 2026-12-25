/** a, b and c */
export const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
