# Chemical Equilibrium

## Reversible reactions and dynamic equilibrium

A reversible reaction proceeds in both directions, written with the symbol $\rightleftharpoons$. Chemical equilibrium is reached when the forward and reverse rates are equal. At that point the concentrations of reactants and products stay constant, but both reactions continue, so the equilibrium is dynamic, not static. Equilibrium can be approached from either side, and a closed system is needed for it to be reached.

## The equilibrium constant

For the general reaction

$$a\mathrm{A} + b\mathrm{B} \rightleftharpoons c\mathrm{C} + d\mathrm{D}$$

the equilibrium constant in terms of molar concentrations is

$$K_c = \frac{[\mathrm{C}]^c\,[\mathrm{D}]^d}{[\mathrm{A}]^a\,[\mathrm{B}]^b}$$

and, for gases, in terms of partial pressures

$$K_p = \frac{P_\mathrm{C}^{\,c}\,P_\mathrm{D}^{\,d}}{P_\mathrm{A}^{\,a}\,P_\mathrm{B}^{\,b}}$$

- Concentrations and pressures are equilibrium values. Products go in the numerator, and each term is raised to its stoichiometric coefficient.
- Pure solids and pure liquids are left out of the expression because their activities are 1.
- The two constants are related by $K_p = K_c\,(RT)^{\Delta n}$, where $\Delta n = (c + d) - (a + b)$ counts gaseous species only. With $P$ in atm and $c$ in mol/L, $R = 0.08206\ \mathrm{L\,atm\,mol^{-1}\,K^{-1}}$.
- $K$ depends only on temperature. It does not depend on initial amounts, on pressure changes, or on a catalyst.
- Reversing a reaction gives $1/K$. Multiplying all coefficients by $n$ raises $K$ to the power $n$. Adding two reactions multiplies their $K$ values.
- A large $K$ ($K \gg 1$) means products are favoured at equilibrium. A small $K$ ($K \ll 1$) means reactants are favoured.

## Reaction quotient Q

The reaction quotient $Q$ has the same form as $K$ but uses the concentrations (or pressures) present at any instant.

- $Q < K$: too few products, so the net reaction goes forward (left to right).
- $Q = K$: the system is at equilibrium.
- $Q > K$: too many products, so the net reaction goes in reverse (right to left).

## Le Chatelier's principle

If a system at equilibrium is disturbed, it shifts in the direction that partly counteracts the disturbance.

- Adding a reactant, or removing a product, shifts the equilibrium towards products.
- Increasing the pressure by reducing the volume shifts it towards the side with fewer moles of gas. If $\Delta n = 0$ there is no shift.
- Adding an inert gas at constant volume changes no partial pressures, so there is no shift.
- Raising the temperature favours the endothermic direction, and $K$ changes. For an exothermic reaction, $K$ decreases as $T$ rises.
- A catalyst speeds up the forward and reverse reactions equally. It lowers the time needed to reach equilibrium but leaves $K$ unchanged.

### The Haber process

$$\mathrm{N_2(g) + 3H_2(g) \rightleftharpoons 2NH_3(g)} \qquad \Delta H^\circ \approx -92\ \mathrm{kJ\,mol^{-1}}$$

$$K_c = \frac{[\mathrm{NH_3}]^2}{[\mathrm{N_2}]\,[\mathrm{H_2}]^3}$$

- The forward reaction is exothermic, and 4 mol of gas become 2 mol ($\Delta n = -2$).
- High pressure favours ammonia, because the equilibrium shifts towards fewer gas moles. Industrial plants use about 150 to 250 atm.
- Low temperature favours a higher yield, because the reaction is exothermic. But low temperature makes the rate too slow.
- The compromise is about 400 to 500 $^\circ\mathrm{C}$ with an iron catalyst. The catalyst speeds up equilibration without changing the yield at a given temperature.
- Ammonia is removed by liquefaction, which pulls the equilibrium to the right, and unreacted $\mathrm{N_2}$ and $\mathrm{H_2}$ are recycled.

## Worked example: ICE table

At 700 K the reaction $\mathrm{H_2(g) + I_2(g) \rightleftharpoons 2HI(g)}$ has $K_c \approx 54$. A 1.00 L vessel starts with 1.00 mol $\mathrm{H_2}$ and 1.00 mol $\mathrm{I_2}$ and no HI. Find the equilibrium concentrations.

| | $[\mathrm{H_2}]$ (M) | $[\mathrm{I_2}]$ (M) | $[\mathrm{HI}]$ (M) |
|---|---|---|---|
| Initial | 1.00 | 1.00 | 0 |
| Change | $-x$ | $-x$ | $+2x$ |
| Equilibrium | $1.00 - x$ | $1.00 - x$ | $2x$ |

$$K_c = \frac{(2x)^2}{(1.00 - x)^2} = 54$$

Both sides are perfect squares, so take the square root:

$$\frac{2x}{1.00 - x} = \sqrt{54} = 7.35 \quad\Rightarrow\quad x = \frac{7.35}{9.35} = 0.786$$

So $[\mathrm{HI}] = 2x = 1.57\ \mathrm{M}$ and $[\mathrm{H_2}] = [\mathrm{I_2}] = 0.214\ \mathrm{M}$. Check: $1.57^2 / 0.214^2 \approx 54$. Here $\Delta n = 0$, so $K_p = K_c$.

## Equilibrium and free energy

The standard Gibbs energy change is linked to the equilibrium constant by

$$\Delta G^\circ = -RT\ln K$$

with $R = 8.314\ \mathrm{J\,mol^{-1}\,K^{-1}}$ and $T$ in kelvin. Away from equilibrium,

$$\Delta G = \Delta G^\circ + RT\ln Q$$

At equilibrium $\Delta G = 0$ and $Q = K$.

- $\Delta G^\circ < 0$ corresponds to $K > 1$.
- $\Delta G^\circ > 0$ corresponds to $K < 1$.
- $\Delta G^\circ = 0$ corresponds to $K = 1$.

For the hydrogen iodide example, $\Delta G^\circ = -(8.314)(700)\ln 54 \approx -2.3\times10^{4}\ \mathrm{J\,mol^{-1}}$, or about $-23\ \mathrm{kJ\,mol^{-1}}$.

The temperature dependence of $K$ follows the van 't Hoff equation:

$$\ln\frac{K_2}{K_1} = -\frac{\Delta H^\circ}{R}\left(\frac{1}{T_2} - \frac{1}{T_1}\right)$$

For the exothermic Haber reaction $\Delta H^\circ < 0$, so $K$ falls as $T$ increases.
