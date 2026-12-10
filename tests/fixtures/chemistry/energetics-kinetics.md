# Energetics and Kinetics

## Enthalpy changes

The enthalpy change, $\Delta H$, is the heat energy change at constant pressure. In an exothermic reaction heat is released to the surroundings, the temperature of the surroundings rises and $\Delta H$ is negative. In an endothermic reaction heat is absorbed and $\Delta H$ is positive. Standard conditions are 100 kPa and a stated temperature, usually 298 K, with solutions at $1.00\ \mathrm{mol\,dm^{-3}}$. The symbol is $\Delta H^\ominus$.

- Standard enthalpy of formation, $\Delta_f H^\ominus$: the enthalpy change when one mole of a compound is formed from its elements in their standard states. For an element in its standard state it is zero.
- Standard enthalpy of combustion, $\Delta_c H^\ominus$: the enthalpy change when one mole of a substance is burned completely in oxygen.
- Standard enthalpy of neutralisation: the enthalpy change when one mole of water is formed from an acid and a base. For a strong acid with a strong base it is about $-57\ \mathrm{kJ\,mol^{-1}}$, because the reaction is always $\mathrm{H^+(aq) + OH^-(aq) \rightarrow H_2O(l)}$.
- Mean bond enthalpy: the energy needed to break one mole of a covalent bond in the gas phase, averaged over many compounds.

## Calorimetry

The heat transferred is

$$q = mc\Delta T$$

where $m$ is the mass of the substance being heated (usually the water or solution, in g), $c$ is its specific heat capacity ($4.18\ \mathrm{J\,g^{-1}\,K^{-1}}$ for water) and $\Delta T$ is the temperature change. Then $\Delta H = -q/n$, where $n$ is the amount in moles that reacted. The minus sign is needed because a temperature rise means an exothermic reaction.

### Worked example: enthalpy of combustion

Burning 0.46 g of ethanol ($M_r = 46.0$) heats 200 g of water from 20.0 to 31.5 $^\circ\mathrm{C}$.

$$q = 200 \times 4.18 \times 11.5 = 9614\ \mathrm{J} = 9.61\ \mathrm{kJ}$$

$$n = \frac{0.46}{46.0} = 0.0100\ \mathrm{mol} \qquad \Delta_c H = -\frac{9.61}{0.0100} = -961\ \mathrm{kJ\,mol^{-1}}$$

The data-book value is $-1367\ \mathrm{kJ\,mol^{-1}}$. The experimental value is less exothermic mainly because of heat loss to the surroundings, incomplete combustion, and evaporation of the fuel.

## Hess's law

Hess's law states that the enthalpy change of a reaction is independent of the route taken, provided the initial and final conditions are the same. It follows from the conservation of energy.

$$\Delta_r H^\ominus = \sum \Delta_f H^\ominus(\text{products}) - \sum \Delta_f H^\ominus(\text{reactants})$$

$$\Delta_r H^\ominus = \sum \Delta_c H^\ominus(\text{reactants}) - \sum \Delta_c H^\ominus(\text{products})$$

With mean bond enthalpies:

$$\Delta H = \sum(\text{bonds broken}) - \sum(\text{bonds formed})$$

Bond breaking is endothermic and bond making is exothermic. Values calculated from mean bond enthalpies are less accurate, because the bond enthalpies are averages and every substance must be gaseous.

Example: for $\mathrm{CH_4(g) + 2O_2(g) \rightarrow CO_2(g) + 2H_2O(l)}$, with $\Delta_f H^\ominus$ of $-75$ for methane, $-394$ for carbon dioxide and $-286\ \mathrm{kJ\,mol^{-1}}$ for water:

$$\Delta_c H^\ominus = [-394 + 2(-286)] - [-75 + 0] = -891\ \mathrm{kJ\,mol^{-1}}$$

## Entropy and feasibility

Entropy, $S$, is a measure of disorder, in $\mathrm{J\,K^{-1}\,mol^{-1}}$. Gases have much higher entropy than liquids, and liquids higher than solids. Entropy increases when a reaction produces more moles of gas.

$$\Delta G = \Delta H - T\Delta S$$

A reaction is feasible when $\Delta G \le 0$. $\Delta S$ must be converted from $\mathrm{J}$ to $\mathrm{kJ}$ before it is used with $\Delta H$. An endothermic reaction with a positive $\Delta S$ becomes feasible above the temperature $T = \Delta H/\Delta S$.

## Collision theory and rates

Particles react only when they collide with energy of at least the activation energy, $E_a$, and with the correct orientation. The rate of reaction is the change in concentration per unit time, in $\mathrm{mol\,dm^{-3}\,s^{-1}}$.

- Raising the temperature increases the rate mainly because a much larger proportion of molecules have energy of at least $E_a$. The increase in collision frequency is a minor effect.
- Raising the concentration, or the pressure of a gas, increases the number of particles per unit volume, so collisions are more frequent.
- A larger surface area of a solid gives more frequent collisions.
- A catalyst provides an alternative route with a lower activation energy. It is not used up, and it does not change $\Delta H$ or the position of equilibrium.

On a Maxwell–Boltzmann distribution, raising the temperature lowers the peak and moves it to the right, and the area under the curve stays the same because the number of molecules is unchanged. A catalyst does not change the curve; it moves $E_a$ to the left.

## Rate equations

$$\text{rate} = k[\mathrm{A}]^m[\mathrm{B}]^n$$

The orders $m$ and $n$ are found by experiment and cannot be read from the balanced equation. The overall order is $m + n$.

- Zero order: the rate does not depend on the concentration, and a concentration–time graph is a straight line.
- First order: the rate is proportional to the concentration, and the half-life is constant, with $t_{1/2} = \ln 2/k$.
- Second order: doubling the concentration quadruples the rate.

Units of $k$: $\mathrm{s^{-1}}$ for first order overall and $\mathrm{mol^{-1}\,dm^{3}\,s^{-1}}$ for second order overall. The rate-determining step is the slowest step of a mechanism, and the species in the rate equation are those that take part in or before that step.

The rate constant depends on temperature through the Arrhenius equation:

$$k = Ae^{-E_a/RT} \qquad \ln k = \ln A - \frac{E_a}{RT}$$

Here $A$ is the pre-exponential factor, $R = 8.31\ \mathrm{J\,K^{-1}\,mol^{-1}}$ and $T$ is in kelvin. A graph of $\ln k$ against $1/T$ is a straight line with gradient $-E_a/R$ and intercept $\ln A$. As a rough guide, a rise of 10 K doubles the rate of many reactions near room temperature.
