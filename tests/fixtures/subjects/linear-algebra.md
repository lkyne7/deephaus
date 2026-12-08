# Eigenvalues and Eigenvectors

## Definition

Let $A$ be an $n \times n$ matrix over the real or complex numbers. A scalar $\lambda$ is an **eigenvalue** of $A$ if there exists a **nonzero** vector $\mathbf{v}$ such that

$$A\mathbf{v} = \lambda \mathbf{v}.$$

The vector $\mathbf{v}$ is then called an **eigenvector** of $A$ corresponding to $\lambda$. The requirement $\mathbf{v} \neq \mathbf{0}$ is essential, since $A\mathbf{0} = \lambda\mathbf{0}$ holds for every $\lambda$. Geometrically, an eigenvector is a direction that the linear map $\mathbf{x} \mapsto A\mathbf{x}$ merely stretches, shrinks or reverses, without rotating it off its line. For a given eigenvalue $\lambda$, the set of all solutions of $A\mathbf{v} = \lambda\mathbf{v}$, together with the zero vector, forms a subspace called the **eigenspace** $E_\lambda = \ker(A - \lambda I)$. Eigenvectors are only determined up to nonzero scalar multiples.

## The characteristic polynomial

The equation $A\mathbf{v} = \lambda\mathbf{v}$ is equivalent to $(A - \lambda I)\mathbf{v} = \mathbf{0}$. This has a nonzero solution exactly when $A - \lambda I$ is singular, that is, when

$$\det(A - \lambda I) = 0.$$

The expression $p(\lambda) = \det(A - \lambda I)$ is a polynomial of degree $n$ in $\lambda$, called the **characteristic polynomial**; its roots are the eigenvalues. By the fundamental theorem of algebra, $A$ has exactly $n$ eigenvalues in $\mathbb{C}$ when counted with multiplicity. The **algebraic multiplicity** of an eigenvalue is its multiplicity as a root of $p$; the **geometric multiplicity** is $\dim E_\lambda$. The geometric multiplicity is always at least $1$ and never exceeds the algebraic multiplicity.

For a $2 \times 2$ matrix the characteristic polynomial takes the form

$$p(\lambda) = \lambda^2 - (\operatorname{tr} A)\,\lambda + \det A.$$

## Worked example

Let

$$A = \begin{pmatrix} 4 & 1 \\ 2 & 3 \end{pmatrix}.$$

Then $\operatorname{tr} A = 7$ and $\det A = 4\cdot 3 - 1 \cdot 2 = 10$, so

$$p(\lambda) = \lambda^2 - 7\lambda + 10 = (\lambda - 5)(\lambda - 2).$$

The eigenvalues are $\lambda_1 = 5$ and $\lambda_2 = 2$.

For $\lambda_1 = 5$ we solve $(A - 5I)\mathbf{v} = \mathbf{0}$:

$$\begin{pmatrix} -1 & 1 \\ 2 & -2 \end{pmatrix}\begin{pmatrix} v_1 \\ v_2 \end{pmatrix} = \begin{pmatrix} 0 \\ 0 \end{pmatrix},$$

which gives $v_1 = v_2$, so $\mathbf{v}_1 = \begin{pmatrix} 1 \\ 1 \end{pmatrix}$ is an eigenvector.

For $\lambda_2 = 2$ we solve $(A - 2I)\mathbf{v} = \mathbf{0}$, i.e. $2v_1 + v_2 = 0$, giving $\mathbf{v}_2 = \begin{pmatrix} 1 \\ -2 \end{pmatrix}$. Check: $A\mathbf{v}_2 = \begin{pmatrix} 2 \\ -4 \end{pmatrix} = 2\mathbf{v}_2$.

## Trace and determinant relations

For any square matrix, counted with algebraic multiplicity,

$$\operatorname{tr} A = \sum_{i=1}^{n} \lambda_i, \qquad \det A = \prod_{i=1}^{n} \lambda_i.$$

In the example, $5 + 2 = 7 = \operatorname{tr} A$ and $5 \cdot 2 = 10 = \det A$. In particular, $A$ is invertible if and only if $0$ is not an eigenvalue. If $A$ is invertible, the eigenvalues of $A^{-1}$ are $1/\lambda_i$; the eigenvalues of $A^k$ are $\lambda_i^k$; and $A$ and $A^{T}$ share the same eigenvalues. The eigenvalues of a triangular matrix are its diagonal entries. The **Cayley–Hamilton theorem** states that every matrix satisfies its own characteristic polynomial: $p(A) = 0$.

## Diagonalisation

A matrix $A$ is **diagonalisable** if there exist an invertible matrix $P$ and a diagonal matrix $D$ with

$$A = PDP^{-1}.$$

The columns of $P$ are eigenvectors of $A$ and the diagonal entries of $D$ are the corresponding eigenvalues. An $n \times n$ matrix is diagonalisable if and only if it has $n$ linearly independent eigenvectors, equivalently if the geometric multiplicity equals the algebraic multiplicity for every eigenvalue. Eigenvectors belonging to distinct eigenvalues are linearly independent, so a matrix with $n$ distinct eigenvalues is always diagonalisable. The converse fails: the identity matrix has a repeated eigenvalue yet is diagonal. By contrast, the matrix $\begin{pmatrix} 1 & 1 \\ 0 & 1 \end{pmatrix}$ has the single eigenvalue $1$ with algebraic multiplicity $2$ but only a one-dimensional eigenspace, so it is not diagonalisable.

For the worked example,

$$P = \begin{pmatrix} 1 & 1 \\ 1 & -2 \end{pmatrix}, \qquad D = \begin{pmatrix} 5 & 0 \\ 0 & 2 \end{pmatrix}.$$

Diagonalisation makes powers easy: $A^k = PD^kP^{-1}$, where $D^k$ simply raises each diagonal entry to the power $k$.

## Symmetric matrices and the spectral theorem

A real matrix is **symmetric** if $A^{T} = A$. Symmetric matrices have especially good behaviour.

**Spectral theorem (real case).** If $A$ is a real symmetric $n \times n$ matrix, then:

- all eigenvalues of $A$ are real;
- eigenvectors belonging to distinct eigenvalues are orthogonal;
- $A$ is orthogonally diagonalisable: there is an orthogonal matrix $Q$ (with $Q^{T}Q = I$) such that $A = QDQ^{T}$, where $D$ is diagonal.

For example, $S = \begin{pmatrix} 2 & 1 \\ 1 & 2 \end{pmatrix}$ has eigenvalues $3$ and $1$ with orthogonal eigenvectors $\begin{pmatrix} 1 \\ 1 \end{pmatrix}$ and $\begin{pmatrix} 1 \\ -1 \end{pmatrix}$. A symmetric matrix is **positive definite** exactly when all of its eigenvalues are strictly positive.
