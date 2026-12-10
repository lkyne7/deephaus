# Acids, Bases and Buffers

## Brønsted–Lowry theory

A Brønsted–Lowry acid is a proton ($\mathrm{H^+}$) donor and a base is a proton acceptor. When an acid loses a proton it forms its conjugate base, and when a base gains a proton it forms its conjugate acid.

$$\mathrm{CH_3COOH(aq) + H_2O(l) \rightleftharpoons CH_3COO^-(aq) + H_3O^+(aq)}$$

Here $\mathrm{CH_3COOH}$ and $\mathrm{CH_3COO^-}$ are one conjugate pair, and $\mathrm{H_3O^+}$ and $\mathrm{H_2O}$ are the other. Water is amphoteric: it acts as a base towards $\mathrm{HCl}$ and as an acid towards $\mathrm{NH_3}$. A Lewis acid is an electron-pair acceptor (for example $\mathrm{BF_3}$ or $\mathrm{AlCl_3}$), and a Lewis base is an electron-pair donor.

## Strong and weak acids

A strong acid dissociates completely in water. The common strong acids are $\mathrm{HCl}$, $\mathrm{HBr}$, $\mathrm{HI}$, $\mathrm{HNO_3}$, $\mathrm{H_2SO_4}$ and $\mathrm{HClO_4}$. A weak acid dissociates only partially, so an equilibrium is set up. Strong bases include $\mathrm{NaOH}$, $\mathrm{KOH}$ and $\mathrm{Ba(OH)_2}$; ammonia is a weak base.

Strength is not the same as concentration. Strength describes the extent of dissociation, while concentration describes the amount dissolved per unit volume.

For a weak acid $\mathrm{HA}$:

$$K_a = \frac{[\mathrm{H^+}][\mathrm{A^-}]}{[\mathrm{HA}]} \qquad pK_a = -\log_{10} K_a$$

The larger the $K_a$ (the smaller the $pK_a$), the stronger the acid. The stronger an acid, the weaker its conjugate base.

| Acid | Formula | $pK_a$ at 25 $^\circ\mathrm{C}$ |
|---|---|---|
| Hydrofluoric acid | $\mathrm{HF}$ | 3.17 |
| Methanoic acid | $\mathrm{HCOOH}$ | 3.75 |
| Ethanoic acid | $\mathrm{CH_3COOH}$ | 4.76 |
| Carbonic acid (first) | $\mathrm{H_2CO_3}$ | 6.35 |
| Ammonium ion | $\mathrm{NH_4^+}$ | 9.25 |
| Phenol | $\mathrm{C_6H_5OH}$ | 10.0 |

## pH and the ionic product of water

$$\mathrm{pH} = -\log_{10}[\mathrm{H^+}] \qquad [\mathrm{H^+}] = 10^{-\mathrm{pH}}$$

Water ionises slightly: $\mathrm{H_2O(l) \rightleftharpoons H^+(aq) + OH^-(aq)}$. The ionic product is

$$K_w = [\mathrm{H^+}][\mathrm{OH^-}] = 1.00\times10^{-14}\ \mathrm{mol^2\,dm^{-6}} \text{ at } 298\ \mathrm{K}$$

so $pK_w = 14.00$ and $\mathrm{pH} + \mathrm{pOH} = 14.00$ at 298 K. The ionisation of water is endothermic, so $K_w$ increases with temperature and the pH of pure water falls below 7 when it is heated. The water is still neutral, because $[\mathrm{H^+}] = [\mathrm{OH^-}]$.

- Strong acid: $[\mathrm{H^+}]$ equals the acid concentration for a monoprotic acid. $0.010\ \mathrm{mol\,dm^{-3}}$ $\mathrm{HCl}$ has pH 2.00.
- Strong base: find $[\mathrm{OH^-}]$, then use $K_w$. $0.010\ \mathrm{mol\,dm^{-3}}$ $\mathrm{NaOH}$ has $[\mathrm{H^+}] = 1.0\times10^{-12}$ and pH 12.00.
- Weak acid: assume $[\mathrm{H^+}] = [\mathrm{A^-}]$ and that $[\mathrm{HA}]$ at equilibrium equals the initial concentration, which gives $[\mathrm{H^+}] = \sqrt{K_a\,[\mathrm{HA}]}$.

### Worked example: pH of a weak acid

Find the pH of $0.100\ \mathrm{mol\,dm^{-3}}$ ethanoic acid ($K_a = 1.74\times10^{-5}\ \mathrm{mol\,dm^{-3}}$).

$$[\mathrm{H^+}] = \sqrt{1.74\times10^{-5}\times 0.100} = 1.32\times10^{-3}\ \mathrm{mol\,dm^{-3}} \qquad \mathrm{pH} = 2.88$$

The approximation is acceptable because less than 5% of the acid has dissociated ($1.32\times10^{-3}/0.100 = 1.3\%$).

## Buffer solutions

A buffer solution resists changes in pH when small amounts of acid or base are added. An acidic buffer is a weak acid with its conjugate base, for example ethanoic acid with sodium ethanoate. A basic buffer is a weak base with its conjugate acid, for example ammonia with ammonium chloride.

- Added acid: $\mathrm{CH_3COO^- + H^+ \rightarrow CH_3COOH}$. The large reservoir of conjugate base removes the added $\mathrm{H^+}$.
- Added base: $\mathrm{CH_3COOH + OH^- \rightarrow CH_3COO^- + H_2O}$. The large reservoir of weak acid removes the added $\mathrm{OH^-}$.

The Henderson–Hasselbalch equation gives the pH of a buffer:

$$\mathrm{pH} = pK_a + \log_{10}\frac{[\mathrm{A^-}]}{[\mathrm{HA}]}$$

When $[\mathrm{A^-}] = [\mathrm{HA}]$, $\mathrm{pH} = pK_a$. A buffer works best within about one pH unit of its $pK_a$, and its capacity is greater when the concentrations of both components are higher. Diluting a buffer does not change its pH, because the ratio stays the same.

Blood is buffered at pH 7.35 to 7.45 mainly by the carbonic acid–hydrogencarbonate system: $\mathrm{H_2CO_3 \rightleftharpoons H^+ + HCO_3^-}$.

## Titration curves and indicators

| Titration | pH at equivalence | Suitable indicator |
|---|---|---|
| Strong acid – strong base | 7 | Methyl orange or phenolphthalein |
| Weak acid – strong base | above 7 | Phenolphthalein |
| Strong acid – weak base | below 7 | Methyl orange |
| Weak acid – weak base | about 7, no sharp change | None suitable |

- An indicator is a weak acid whose acid form $\mathrm{HIn}$ and conjugate base $\mathrm{In^-}$ have different colours. It changes colour over a range of about $pK_{In} \pm 1$, and that range must lie within the vertical part of the titration curve.
- Methyl orange is red in acid and yellow in alkali, changing over pH 3.1 to 4.4. Phenolphthalein is colourless in acid and pink in alkali, changing over pH 8.3 to 10.0.
- At the half-equivalence point of a weak acid–strong base titration, half the acid has been neutralised, so $[\mathrm{HA}] = [\mathrm{A^-}]$ and $\mathrm{pH} = pK_a$. This is the centre of the buffer region.
- The equivalence point of a weak acid–strong base titration is above 7 because the conjugate base hydrolyses water: $\mathrm{A^- + H_2O \rightleftharpoons HA + OH^-}$.
