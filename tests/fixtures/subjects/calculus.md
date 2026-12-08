# Differentiation: Lecture Notes

## 1. The derivative as a limit

The **derivative** of a function $f$ at a point $x$ is defined by

$$f'(x) = \lim_{h \to 0} \frac{f(x+h) - f(x)}{h},$$

provided the limit exists. If it exists, $f$ is said to be **differentiable** at $x$. Equivalent notations are $\frac{df}{dx}$, $\frac{d}{dx}f(x)$ and $Df$.

- Geometrically, $f'(a)$ is the slope of the tangent line to $y = f(x)$ at $x = a$.
- The tangent line at $a$ is $y = f(a) + f'(a)(x - a)$.
- Physically, if $s(t)$ is position, then $s'(t)$ is instantaneous velocity.
- Differentiable implies continuous, but not conversely: $f(x) = |x|$ is continuous at $0$ but not differentiable there, because the one-sided limits of the difference quotient are $-1$ and $+1$.

**Example (from the definition).** For $f(x) = x^2$:

$$\frac{(x+h)^2 - x^2}{h} = \frac{2xh + h^2}{h} = 2x + h \to 2x \quad \text{as } h \to 0,$$

so $f'(x) = 2x$.

## 2. Basic rules

Let $c$ be a constant and $f, g$ differentiable.

- **Constant rule:** $\frac{d}{dx}(c) = 0$.
- **Power rule:** $\frac{d}{dx}x^n = n x^{n-1}$ for any real $n$ (for $x > 0$ when $n$ is not an integer).
- **Constant multiple and sum rules:** $(cf)' = cf'$ and $(f + g)' = f' + g'$.
- **Product rule:**

$$(fg)' = f'g + fg'$$

- **Quotient rule** (where $g(x) \neq 0$):

$$\left(\frac{f}{g}\right)' = \frac{f'g - fg'}{g^2}$$

- **Chain rule:** if $y = f(u)$ and $u = g(x)$, then

$$\frac{dy}{dx} = \frac{dy}{du}\cdot\frac{du}{dx}, \qquad \text{i.e. } (f \circ g)'(x) = f'(g(x))\, g'(x).$$

## 3. Derivatives of standard functions

| Function | Derivative |
|---|---|
| $\sin x$ | $\cos x$ |
| $\cos x$ | $-\sin x$ |
| $e^{x}$ | $e^{x}$ |
| $\ln x$ (for $x > 0$) | $\frac{1}{x}$ |
| $a^{x}$ (for $a > 0$) | $a^{x}\ln a$ |

- The angle $x$ must be in **radians**; the results rely on the limit $\lim_{x \to 0} \frac{\sin x}{x} = 1$.
- $e$ is the unique base for which $\frac{d}{dx}a^x = a^x$, since $\ln e = 1$.
- Consequences via the quotient rule: $\frac{d}{dx}\tan x = \sec^2 x$.
- Combined with the chain rule: $\frac{d}{dx}\ln|f(x)| = \frac{f'(x)}{f(x)}$.

## 4. Worked examples

**Example A (product and chain rules).** Differentiate $y = x^2 \sin(3x)$.

Take $f = x^2$ and $g = \sin(3x)$. Then $f' = 2x$ and, by the chain rule, $g' = 3\cos(3x)$. Hence

$$y' = 2x\sin(3x) + 3x^2\cos(3x).$$

**Example B (quotient rule).** Differentiate $y = \frac{e^{x}}{x^2 + 1}$.

$$y' = \frac{e^{x}(x^2 + 1) - e^{x}(2x)}{(x^2+1)^2} = \frac{e^{x}(x - 1)^2}{(x^2+1)^2}.$$

Since the numerator is non-negative, $y$ is non-decreasing everywhere.

**Example C (nested chain rule).** For $y = e^{3x^2}$, let $u = 3x^2$. Then $\frac{dy}{dx} = e^{u}\cdot 6x = 6x\,e^{3x^2}$.

## 5. Implicit differentiation

When $y$ is defined implicitly by an equation in $x$ and $y$, differentiate both sides with respect to $x$, treating $y$ as a function of $x$, so that every derivative of a term in $y$ picks up a factor $\frac{dy}{dx}$ by the chain rule. Then solve for $\frac{dy}{dx}$.

**Example D.** For the circle $x^2 + y^2 = 25$:

$$2x + 2y\frac{dy}{dx} = 0 \quad\Longrightarrow\quad \frac{dy}{dx} = -\frac{x}{y} \quad (y \neq 0).$$

At the point $(3, 4)$ the slope is $-\frac{3}{4}$, so the tangent line is $y - 4 = -\frac{3}{4}(x - 3)$, which simplifies to $3x + 4y = 25$. At $(5, 0)$ the tangent is vertical because $y = 0$.

**Example E.** For $x y = 1$: the product rule gives $y + x\frac{dy}{dx} = 0$, so $\frac{dy}{dx} = -\frac{y}{x} = -\frac{1}{x^2}$, consistent with differentiating $y = x^{-1}$ directly.

## 6. Logarithmic differentiation

For $y = x^{x}$ with $x > 0$, take logarithms: $\ln y = x\ln x$. Differentiating implicitly,

$$\frac{1}{y}\frac{dy}{dx} = \ln x + 1 \quad\Longrightarrow\quad \frac{dy}{dx} = x^{x}(\ln x + 1).$$

The power rule cannot be used here because the exponent is not constant.

## 7. Higher derivatives

The second derivative is $f''(x) = \frac{d}{dx}f'(x)$, written $\frac{d^2 f}{dx^2}$. For $f(x) = \sin x$ the derivatives cycle with period four: $\cos x, -\sin x, -\cos x, \sin x$.

## 8. Inverse trigonometric derivatives

- $\frac{d}{dx}\arcsin x = \frac{1}{\sqrt{1-x^2}}$ for $-1 < x < 1$.
- $\frac{d}{dx}\arctan x = \frac{1}{1+x^2}$ for all real $x$.

These follow from implicit differentiation: if $y = \arctan x$ then $\tan y = x$, so $\sec^2 y \cdot y' = 1$, and $\sec^2 y = 1 + \tan^2 y = 1 + x^2$.

## 9. Theorems that use the derivative

- **Fermat's theorem:** if $f$ has a local maximum or minimum at an interior point $c$ and $f'(c)$ exists, then $f'(c) = 0$. Points where $f'(c) = 0$ or $f'(c)$ does not exist are called **critical points**.
- **Mean Value Theorem:** if $f$ is continuous on $[a,b]$ and differentiable on $(a,b)$, there is some $c \in (a,b)$ with

$$f'(c) = \frac{f(b) - f(a)}{b - a}.$$

- **Rolle's theorem** is the special case $f(a) = f(b)$, which gives $f'(c) = 0$.
- **L'Hôpital's rule:** if $\lim_{x \to a}\frac{f(x)}{g(x)}$ has the form $\frac{0}{0}$ or $\frac{\pm\infty}{\pm\infty}$, then the limit equals $\lim_{x \to a}\frac{f'(x)}{g'(x)}$, provided the latter limit exists. For example, $\lim_{x \to 0}\frac{\sin x}{x} = \lim_{x \to 0}\frac{\cos x}{1} = 1$.
- **Second derivative test:** if $f'(c) = 0$ and $f''(c) > 0$, then $f$ has a local minimum at $c$; if $f''(c) < 0$, a local maximum.
