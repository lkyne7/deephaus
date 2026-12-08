# Algorithms and Data Structures

## Asymptotic notation

Asymptotic notation describes how a function's growth behaves for large input size $n$.

- **Big-O (upper bound):** $f(n) = O(g(n))$ if there exist constants $c > 0$ and $n_0$ such that $f(n) \le c\,g(n)$ for all $n \ge n_0$.
- **Big-Omega (lower bound):** $f(n) = \Omega(g(n))$ if $f(n) \ge c\,g(n)$ for all $n \ge n_0$.
- **Big-Theta (tight bound):** $f(n) = \Theta(g(n))$ if $f(n)$ is both $O(g(n))$ and $\Omega(g(n))$.
- Constants and lower-order terms are dropped: $3n^2 + 10n + 7 = \Theta(n^2)$.
- Common growth orders from slowest to fastest growing: $O(1)$, $O(\log n)$, $O(n)$, $O(n \log n)$, $O(n^2)$, $O(2^n)$, $O(n!)$.
- Big-O is not the same as "worst case": the worst-case, average-case and best-case running times of an algorithm can each be described with $O$, $\Omega$ or $\Theta$.

## Binary search

Binary search finds a target in a **sorted** array by repeatedly halving the search interval. Each step compares the target with the middle element, so the time complexity is $O(\log n)$ and the extra space is $O(1)$ for the iterative version.

```python
def binary_search(a, target):
    lo, hi = 0, len(a) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if a[mid] == target:
            return mid
        elif a[mid] < target:
            lo = mid + 1
        else:
            hi = mid - 1
    return -1
```

- It returns the index of the target, or $-1$ if absent.
- The best case is $O(1)$ (the target is the first midpoint). The worst case needs about $\lfloor \log_2 n \rfloor + 1$ comparisons.

## Merge sort and quicksort

**Merge sort** is divide and conquer: split the array in half, sort each half recursively, then merge the two sorted halves in linear time. Its recurrence is $T(n) = 2T(n/2) + \Theta(n)$, which solves to $\Theta(n \log n)$.

- Best, average and worst case: all $\Theta(n \log n)$.
- **Stable** (equal keys keep their original order).
- Space: $O(n)$ auxiliary for the merge buffer.

**Quicksort** picks a pivot, partitions the array so smaller elements lie on one side and larger on the other, then recurses on both sides.

- Best and average case: $O(n \log n)$.
- Worst case: $O(n^2)$, which occurs when pivots are consistently the smallest or largest element, for example when picking the first element of an already sorted array.
- Typical in-place implementations are **not stable**.
- Space: $O(\log n)$ expected for the recursion stack (in-place partitioning).
- Choosing a random pivot or the median of three makes the worst case unlikely. In practice quicksort is often faster than merge sort because of good cache behaviour and small constants.
- Any comparison-based sort needs $\Omega(n \log n)$ comparisons in the worst case.

## Hash tables

A hash table maps keys to array slots using a hash function $h(k)$. Expected insert, lookup and delete take $O(1)$ time, but the worst case is $O(n)$ if many keys collide.

- **Load factor:** $\alpha = n/m$, where $n$ is the number of stored keys and $m$ is the number of slots.
- A **collision** occurs when two distinct keys hash to the same slot.
- **Separate chaining:** each slot holds a linked list (or other container) of all keys that hash there. The load factor can exceed 1, and the expected cost of an unsuccessful search is $\Theta(1 + \alpha)$.
- **Open addressing:** every key is stored in the array itself, and a probe sequence finds another slot after a collision. This requires $\alpha \le 1$. Variants are linear probing (try $h(k)+i$), quadratic probing, and double hashing. Linear probing suffers from primary clustering.
- Deletion in open addressing needs tombstone markers so that probe sequences are not broken.
- When $\alpha$ passes a threshold (for example 0.75 in many implementations), the table is **resized**, usually doubled, and all keys are rehashed. This gives amortised $O(1)$ insertion.

## Binary heaps

A binary heap is a complete binary tree stored in an array that satisfies the heap property. In a **min-heap**, every parent is less than or equal to its children, so the minimum is at the root. A max-heap is the reverse.

- With a 0-indexed array, the node at index $i$ has parent $\lfloor (i-1)/2 \rfloor$ and children $2i+1$ and $2i+2$.
- The height of a heap of $n$ nodes is $\lfloor \log_2 n \rfloor$.
- **Insert:** append at the end, then sift up. Time $O(\log n)$.
- **Extract-min:** swap the root with the last element, remove it, then sift down. Time $O(\log n)$.
- **Peek** at the minimum: $O(1)$.
- **Build-heap** from an unsorted array: $O(n)$, not $O(n \log n)$.
- Heaps implement priority queues. Heapsort runs in $O(n \log n)$ time and $O(1)$ extra space, but is not stable.

## Dijkstra's algorithm

Dijkstra's algorithm computes shortest paths from a single source vertex to all other vertices in a weighted graph.

- It requires **non-negative edge weights**. With a negative edge the greedy assumption fails, since a vertex finalised earlier might later be reached more cheaply; use Bellman-Ford instead.
- It is a greedy algorithm. Keep a tentative distance $d[v]$ for every vertex, initialised to $\infty$ except $d[s] = 0$. Repeatedly extract the unvisited vertex $u$ with the smallest $d[u]$, mark it final, and **relax** each outgoing edge $(u, v)$ with weight $w$: if $d[u] + w < d[v]$, update $d[v]$.
- With a **binary heap** (priority queue), the running time is
$$O\big((V + E)\log V\big)$$
- With a simple array and linear scan for the minimum, it is $O(V^2)$.
- With a Fibonacci heap it improves to $O(E + V \log V)$.
- Storing predecessor pointers during relaxation lets us reconstruct the actual shortest path.
