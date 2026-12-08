# Nucleophilic Substitution and Elimination of Alkyl Halides

## Overview

In a nucleophilic substitution, a nucleophile ($\mathrm{Nu^-}$ or $\mathrm{Nu{:}}$) replaces a leaving group ($\mathrm{X}$) on an sp$^3$ carbon:

$$\mathrm{R{-}X + Nu^- \longrightarrow R{-}Nu + X^-}$$

There are two limiting mechanisms, $S_N2$ (substitution, nucleophilic, bimolecular) and $S_N1$ (unimolecular). Elimination reactions, E2 and E1, compete with them.

## The $S_N2$ mechanism

- It is a single concerted step. The nucleophile attacks the carbon from the side opposite the leaving group (backside attack), as the C-X bond breaks.
- The transition state is a trigonal bipyramid with partial bonds to both $\mathrm{Nu}$ and $\mathrm{X}$ and no intermediate.
- Rate law: $\text{rate} = k[\mathrm{R{-}X}][\mathrm{Nu^-}]$. It is second order overall.
- Stereochemistry: complete inversion of configuration at the carbon (Walden inversion). For example, $(S)$-2-bromobutane reacting with $\mathrm{I^-}$ gives $(R)$-2-iodobutane.
- Steric hindrance slows the reaction, so the order of reactivity is $\mathrm{CH_3{-}X} > 1^\circ > 2^\circ \gg 3^\circ$. Tertiary halides do not react by $S_N2$.
- Example: $\mathrm{CH_3CH_2Br + NaCN \xrightarrow{DMSO} CH_3CH_2CN + NaBr}$.

## The $S_N1$ mechanism

1. Ionisation (slow, rate-determining): $\mathrm{R{-}X \rightarrow R^+ + X^-}$, which forms a planar carbocation.
2. Nucleophilic attack (fast) on the carbocation.
3. If the nucleophile is neutral (water, alcohol), a final deprotonation gives the neutral product.

- Rate law: $\text{rate} = k[\mathrm{R{-}X}]$. It is first order, and the nucleophile does not appear.
- Stereochemistry: the nucleophile attacks either face of the planar $\mathrm{sp^2}$ cation, so a chiral substrate gives a racemic mixture (racemisation). In practice there is often a slight excess of inversion because of ion pairing.
- Reactivity follows carbocation stability: $3^\circ > 2^\circ \gg 1^\circ$, methyl. Allylic and benzylic halides also react well because their cations are resonance-stabilised.
- Carbocations can rearrange by a hydride or methyl shift to give a more stable cation.
- Example: $\mathrm{(CH_3)_3CBr + H_2O \rightarrow (CH_3)_3COH + HBr}$.

## Comparison of $S_N1$ and $S_N2$

| Feature | $S_N2$ | $S_N1$ |
|---|---|---|
| Steps | One (concerted) | Two (carbocation intermediate) |
| Rate law | $k[\mathrm{RX}][\mathrm{Nu}]$ | $k[\mathrm{RX}]$ |
| Substrate | $\mathrm{CH_3} > 1^\circ > 2^\circ$ | $3^\circ > 2^\circ$ |
| Stereochemistry | Inversion | Racemisation |
| Nucleophile | Strong, high concentration | Weak is fine (often the solvent) |
| Solvent | Polar aprotic | Polar protic |
| Rearrangements | No | Possible |

## Solvent effects

- Polar protic solvents (water, methanol, ethanol, acetic acid) have O-H or N-H bonds. They stabilise carbocations and leaving groups by solvation and hydrogen bonding, so they favour $S_N1$. They also hydrogen-bond to anionic nucleophiles and make them less reactive, which hurts $S_N2$.
- Polar aprotic solvents (DMSO, DMF, acetone, acetonitrile) dissolve salts but do not hydrogen-bond to anions. The nucleophile is left "naked" and more reactive, so they favour $S_N2$.
- In protic solvents, nucleophilicity of the halides increases down the group: $\mathrm{I^-} > \mathrm{Br^-} > \mathrm{Cl^-} > \mathrm{F^-}$. In polar aprotic solvents the order reverses and follows basicity, so $\mathrm{F^-}$ is the strongest.

## Leaving groups

A good leaving group is a weak base that is stable as an anion. The conjugate acid should be strong.

- Halides: $\mathrm{I^-} > \mathrm{Br^-} > \mathrm{Cl^-} \gg \mathrm{F^-}$. This order follows the strength of $\mathrm{HX}$ ($\mathrm{HI}$ is the strongest acid).
- Sulfonates such as tosylate ($\mathrm{TsO^-}$), mesylate and triflate are excellent leaving groups. They convert an alcohol into a substrate suitable for substitution.
- $\mathrm{HO^-}$, $\mathrm{RO^-}$ and $\mathrm{NH_2^-}$ are poor leaving groups. Protonating an alcohol turns $\mathrm{-OH}$ into $\mathrm{-OH_2^+}$, which leaves as water.
- The leaving-group trend applies to both $S_N1$ and $S_N2$.

## Elimination: E2 and E1

Elimination removes $\mathrm{HX}$ from adjacent carbons and forms a C=C bond.

- E2: one concerted step with a strong base. Rate $= k[\mathrm{RX}][\mathrm{Base}]$. The $\beta$-hydrogen and the leaving group must be anti-periplanar (dihedral angle $180^\circ$). Reactivity is $3^\circ > 2^\circ > 1^\circ$.
- E1: two steps through the same carbocation as $S_N1$. Rate $= k[\mathrm{RX}]$. It competes with $S_N1$, and higher temperature favours elimination over substitution.

### Zaitsev's rule

When elimination can give more than one alkene, the more highly substituted (more stable) alkene is the major product. Example: 2-bromo-2-methylbutane with sodium ethoxide ($\mathrm{NaOEt}$) gives mainly 2-methylbut-2-ene (trisubstituted) and a minor amount of 2-methylbut-1-ene (disubstituted).

A bulky base such as potassium tert-butoxide ($\mathrm{KOC(CH_3)_3}$) removes the more accessible hydrogen and gives mainly the less substituted (Hofmann) alkene.

## Predicting the outcome

- Primary halide with a strong, unhindered nucleophile: $S_N2$.
- Primary halide with a bulky strong base: E2.
- Secondary halide with a strong base: mainly E2. With a good nucleophile that is a weak base ($\mathrm{I^-}$, $\mathrm{CN^-}$, $\mathrm{N_3^-}$) in an aprotic solvent: $S_N2$.
- Tertiary halide with a strong base: E2. With a weak nucleophile in a protic solvent: $S_N1$ and E1 mixture.
- Heat favours elimination over substitution, because elimination produces more molecules and has a larger entropy gain.
