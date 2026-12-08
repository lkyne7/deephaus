# Circuit Analysis

## Ohm's law and power

For a resistor, the voltage across it is proportional to the current through it:

$$V = IR$$

where $V$ is in volts (V), $I$ in amperes (A) and $R$ in ohms ($\Omega$). The power dissipated is

$$P = VI = I^2 R = \frac{V^2}{R}$$

and is measured in watts (W). The passive sign convention takes current as entering the terminal at the higher potential, so a resistor always absorbs power. Conductance is $G = 1/R$, measured in siemens (S).

## Kirchhoff's laws

- **Kirchhoff's current law (KCL):** the algebraic sum of currents entering any node is zero, $\sum I = 0$. It expresses conservation of charge.
- **Kirchhoff's voltage law (KVL):** the algebraic sum of voltages around any closed loop is zero, $\sum V = 0$. It expresses conservation of energy.

## Series and parallel resistors

Resistors in series carry the same current, and their resistances add:

$$R_{eq} = R_1 + R_2 + \cdots + R_n$$

Resistors in parallel share the same voltage, and their conductances add:

$$\frac{1}{R_{eq}} = \frac{1}{R_1} + \frac{1}{R_2} + \cdots + \frac{1}{R_n}$$

For two resistors in parallel, $R_{eq} = \dfrac{R_1 R_2}{R_1 + R_2}$. The parallel equivalent is always smaller than the smallest branch resistance. For example, $6\,\Omega \parallel 3\,\Omega = 2\,\Omega$.

## Voltage and current dividers

- **Voltage divider** (two resistors in series across a source $V_s$): the voltage across $R_2$ is
$$V_2 = V_s \frac{R_2}{R_1 + R_2}$$
- **Current divider** (two resistors in parallel fed by a total current $I_s$): the current through $R_1$ is
$$I_1 = I_s \frac{R_2}{R_1 + R_2}$$

Note that in the current divider the *other* resistor appears in the numerator, so the smaller resistance carries the larger share of the current.

## Thévenin and Norton equivalents

Any linear two-terminal network containing sources and resistors can be replaced, as seen from its terminals, by:

- a **Thévenin equivalent**: an ideal voltage source $V_{th}$ in series with a resistance $R_{th}$;
- a **Norton equivalent**: an ideal current source $I_N$ in parallel with a resistance $R_N = R_{th}$.

Procedure:

1. $V_{th}$ is the open-circuit voltage $V_{oc}$ across the terminals.
2. $R_{th}$ is found by turning off all independent sources (voltage sources become short circuits, current sources become open circuits) and finding the resistance seen from the terminals. Alternatively, $R_{th} = V_{oc}/I_{sc}$.
3. $I_N$ is the short-circuit current $I_{sc}$, and $I_N = V_{th}/R_{th}$.

**Worked example.** A 12 V source is in series with $R_1 = 6\,\Omega$. A resistor $R_2 = 3\,\Omega$ connects from the far end of $R_1$ back to the source's negative terminal. The load is connected across $R_2$.

- Open-circuit voltage (voltage divider): $V_{th} = 12 \times \dfrac{3}{6+3} = 4\ \text{V}$.
- With the source shorted, $R_1$ and $R_2$ are in parallel: $R_{th} = 6 \parallel 3 = 2\,\Omega$.
- Norton current: $I_N = 4/2 = 2\ \text{A}$, with $R_N = 2\,\Omega$.
- If a load $R_L = 2\,\Omega$ is attached, $I_L = \dfrac{4}{2+2} = 1\ \text{A}$ and $V_L = 2\ \text{V}$.

Maximum power transfer occurs when $R_L = R_{th}$, giving $P_{max} = \dfrac{V_{th}^2}{4R_{th}}$. The $2\,\Omega$ load above is matched to $R_{th}$, so $P_{max} = 16/8 = 2\ \text{W}$, which agrees with $I_L^2 R_L = 1^2 \times 2 = 2\ \text{W}$.

## RC circuits

A capacitor obeys $i = C\,\dfrac{dv}{dt}$, and its stored energy is $\tfrac{1}{2}CV^2$. The voltage across a capacitor cannot change instantaneously.

The **time constant** of an RC circuit is

$$\tau = RC$$

with units of seconds (ohms times farads). For a capacitor initially uncharged and charged through a resistor $R$ from a DC source $V_s$ at $t = 0$:

$$v_C(t) = V_s\left(1 - e^{-t/RC}\right)$$

- At $t = \tau$ the capacitor has reached about 63.2% of $V_s$.
- At $t = 5\tau$ it has reached about 99.3% of $V_s$, and is usually considered fully charged.
- During discharge from an initial voltage $V_0$, $v_C(t) = V_0 e^{-t/RC}$, which falls to about 36.8% of $V_0$ after one time constant.

Example: $R = 10\ \text{k}\Omega$ and $C = 100\ \mu\text{F}$ give $\tau = 10^4 \times 10^{-4} = 1\ \text{s}$.

## Ideal operational amplifiers

An ideal op-amp has infinite open-loop gain, infinite input resistance and zero output resistance. With negative feedback, two rules apply:

1. **No current flows into either input terminal** ($i_+ = i_- = 0$).
2. **The two inputs are at the same voltage** ($v_+ = v_-$), the "virtual short"; with the non-inverting input grounded, the inverting input is a virtual ground.

**Inverting amplifier:** input resistor $R_{in}$ feeds the inverting input, and feedback resistor $R_f$ connects output to the inverting input.

$$\frac{V_{out}}{V_{in}} = -\frac{R_f}{R_{in}}$$

**Non-inverting amplifier:** the input drives the non-inverting terminal, and a divider ($R_f$ from output to inverting input, $R_g$ from inverting input to ground) sets the gain.

$$\frac{V_{out}}{V_{in}} = 1 + \frac{R_f}{R_g}$$

The non-inverting gain is always at least 1. A **voltage follower** is the special case with $R_f = 0$ (or $R_g = \infty$), giving gain 1.
