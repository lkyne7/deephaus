# Newtonian Mechanics

## Newton's three laws

1. First law (inertia): an object remains at rest or in uniform motion in a straight line unless a net external force acts on it. This holds in inertial frames.
2. Second law: the net force equals the rate of change of momentum. For constant mass,
$$\sum \vec{F} = m\vec{a}$$
The SI unit of force is the newton, $1\ \mathrm{N} = 1\ \mathrm{kg\,m\,s^{-2}}$.
3. Third law: if object A exerts a force on B, then B exerts an equal and opposite force on A: $\vec{F}_{AB} = -\vec{F}_{BA}$. The two forces act on different objects, so they never cancel in a single free-body diagram.

## Free-body diagrams

A free-body diagram shows one object as a point, with only the forces acting on it drawn as arrows.

- Weight $W = mg$ acts downward, with $g = 9.8\ \mathrm{m/s^2}$.
- The normal force $N$ is perpendicular to the contact surface.
- Friction $f$ acts parallel to the surface, opposing relative sliding (or its tendency).
- Choose axes, resolve forces into components, and apply $\sum F_x = ma_x$ and $\sum F_y = ma_y$.
- On an incline of angle $\theta$ the weight components are $mg\sin\theta$ along the slope and $mg\cos\theta$ perpendicular to it, so $N = mg\cos\theta$ if there are no other perpendicular forces.

## Friction

- Static friction adjusts to prevent sliding, up to a maximum: $f_s \le \mu_s N$.
- Kinetic friction acts once sliding starts: $f_k = \mu_k N$.
- Usually $\mu_k < \mu_s$. The coefficients are dimensionless.
- Friction is roughly independent of the contact area and (for kinetic friction) of speed.

## Work and kinetic energy

The work done by a constant force over a displacement $\vec{d}$ is

$$W = \vec{F}\cdot\vec{d} = Fd\cos\theta$$

The unit is the joule, $1\ \mathrm{J} = 1\ \mathrm{N\,m}$. For a variable force, $W = \int \vec{F}\cdot d\vec{r}$.

The work-energy theorem says that the net work on an object equals its change in kinetic energy:

$$W_\mathrm{net} = \Delta K = \tfrac{1}{2}mv_f^2 - \tfrac{1}{2}mv_i^2$$

Other energy forms are gravitational potential energy $U_g = mgh$ and spring potential energy $U_s = \tfrac{1}{2}kx^2$. Power is $P = dW/dt = \vec{F}\cdot\vec{v}$, in watts ($1\ \mathrm{W} = 1\ \mathrm{J/s}$).

## Conservation of mechanical energy

If only conservative forces (gravity, ideal springs) do work, then

$$K_i + U_i = K_f + U_f$$

Friction and air drag are non-conservative. With them, $K_i + U_i + W_\mathrm{nc} = K_f + U_f$, where $W_\mathrm{nc}$ is negative and the lost mechanical energy becomes thermal energy.

## Momentum and impulse

- Linear momentum: $\vec{p} = m\vec{v}$, in $\mathrm{kg\,m/s}$.
- Impulse: $\vec{J} = \int \vec{F}\,dt = \vec{F}_\mathrm{avg}\,\Delta t = \Delta\vec{p}$ (impulse-momentum theorem). Unit: $\mathrm{N\,s}$.
- If the net external force on a system is zero, its total momentum is conserved: $\sum \vec{p}_i = \sum \vec{p}_f$.

## Collisions

- Elastic collision: both momentum and kinetic energy are conserved.
- Inelastic collision: momentum is conserved but kinetic energy is not. Some of it becomes heat, sound or deformation.
- Perfectly inelastic collision: the objects stick together and move with a common velocity. This loses the maximum kinetic energy consistent with momentum conservation.
- Momentum is conserved in all collisions as long as external forces are negligible during the impact.

For a one-dimensional elastic collision of mass $m_1$ with velocity $v_1$ hitting mass $m_2$ at rest,

$$v_1' = \frac{m_1 - m_2}{m_1 + m_2}\,v_1, \qquad v_2' = \frac{2m_1}{m_1 + m_2}\,v_1$$

If the masses are equal, the objects exchange velocities. The coefficient of restitution $e = -(v_{2}' - v_{1}')/(v_2 - v_1)$ equals 1 for elastic and 0 for perfectly inelastic collisions.

## Worked problem 1: ramp and rough floor

A 2.0 kg block is released from rest at a height $h = 1.5\ \mathrm{m}$ on a frictionless curved ramp. At the bottom it slides onto a horizontal surface with $\mu_k = 0.30$. Find the speed at the bottom and the distance it slides before stopping.

Speed at the bottom (energy conservation):

$$mgh = \tfrac{1}{2}mv^2 \;\Rightarrow\; v = \sqrt{2gh} = \sqrt{2(9.8)(1.5)} = 5.4\ \mathrm{m/s}$$

On the rough surface $N = mg = (2.0)(9.8) = 19.6\ \mathrm{N}$, so $f_k = \mu_k N = (0.30)(19.6) = 5.9\ \mathrm{N}$. The work-energy theorem gives

$$-f_k d = 0 - \tfrac{1}{2}mv^2 \;\Rightarrow\; d = \frac{\tfrac{1}{2}(2.0)(29.4)}{5.9} = 5.0\ \mathrm{m}$$

The mass cancels, and $d = h/\mu_k = 1.5/0.30 = 5.0\ \mathrm{m}$.

## Worked problem 2: perfectly inelastic collision

A 1200 kg car moving at $15\ \mathrm{m/s}$ strikes a stationary 800 kg car, and the two stick together. Find the final speed, the kinetic energy lost, and the average force if the collision lasts 0.10 s.

Momentum conservation:

$$(1200)(15) = (1200 + 800)\,v_f \;\Rightarrow\; v_f = \frac{18000}{2000} = 9.0\ \mathrm{m/s}$$

Kinetic energy before: $\tfrac{1}{2}(1200)(15)^2 = 1.35\times10^5\ \mathrm{J}$. After: $\tfrac{1}{2}(2000)(9.0)^2 = 8.1\times10^4\ \mathrm{J}$. The loss is $5.4\times10^4\ \mathrm{J}$, which is 40% of the original.

The impulse on the 800 kg car is $\Delta p = (800)(9.0) - 0 = 7200\ \mathrm{N\,s}$. So $F_\mathrm{avg} = 7200/0.10 = 7.2\times10^4\ \mathrm{N}$.
