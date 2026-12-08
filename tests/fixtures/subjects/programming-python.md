# Python Programming Notes

## Mutable and immutable types

- **Immutable** objects cannot be changed after creation: `int`, `float`, `bool`, `str`, `tuple`, `frozenset`, `bytes`.
- **Mutable** objects can be modified in place: `list`, `dict`, `set`, `bytearray`.
- Assigning one name to another does not copy the object; both names refer to the same object.

```python
a = [1, 2, 3]
b = a            # b is another name for the same list
b.append(4)
print(a)         # [1, 2, 3, 4]

s = "hi"
t = s + "!"      # creates a new string; s is unchanged
print(s, t)      # hi hi!
```

- Use `a.copy()` or `a[:]` for a shallow copy, and `copy.deepcopy(a)` when the list contains nested mutable objects.
- Only hashable (in practice immutable) objects can be dictionary keys or set members.

## Lists, tuples, dicts and sets

- **list:** ordered, mutable, allows duplicates, written `[1, 2, 3]`.
- **tuple:** ordered, immutable, written `(1, 2, 3)`. A one-element tuple needs a trailing comma: `(1,)`. A tuple containing a list can still have that list mutated.
- **dict:** mappings from unique, hashable keys to values, written `{"a": 1}`. Since Python 3.7, dictionaries preserve insertion order.
- **set:** unordered collection of unique, hashable elements, written `{1, 2, 3}`. Use `set()` for an empty set, because `{}` creates an empty dict. Membership tests on sets and dicts take average $O(1)$ time; on lists they take $O(n)$.

```python
print({1, 2, 3} & {2, 3, 4})   # {2, 3}  (intersection)
print({1, 2} | {2, 3})         # {1, 2, 3}  (union)
d = {"a": 1}
d["b"] = 2
print(d.get("z", 0))           # 0
```

## List comprehensions

A comprehension builds a list from an iterable, with an optional filter: `[expression for item in iterable if condition]`.

```python
squares = [x**2 for x in range(5) if x % 2 == 0]
print(squares)   # [0, 4, 16]
```

- Dict and set comprehensions use braces: `{k: v for ...}` and `{x for ...}`.
- Using parentheses instead of brackets gives a generator expression, `(x**2 for x in range(5))`, which produces values lazily.

## Functions and default arguments

- Functions are defined with `def`, and return `None` if no `return` statement is executed.
- Default values are evaluated **once**, when the function is defined, not on each call. A mutable default (such as a list) is therefore shared across calls.

```python
def add_item(x, items=[]):      # buggy
    items.append(x)
    return items

print(add_item(1))   # [1]
print(add_item(2))   # [1, 2]  (same list reused)

def add_item_fixed(x, items=None):
    if items is None:
        items = []
    items.append(x)
    return items

print(add_item_fixed(1))   # [1]
print(add_item_fixed(2))   # [2]
```

## `*args` and `**kwargs`

- `*args` collects extra positional arguments into a **tuple**.
- `**kwargs` collects extra keyword arguments into a **dict**.

```python
def f(*args, **kwargs):
    print(args, kwargs)

f(1, 2, a=3)   # (1, 2) {'a': 3}
```

- In a call, `*` and `**` unpack a sequence or mapping into arguments: `f(*[1, 2], **{"a": 3})`.

## Generators and `yield`

- A function containing `yield` is a **generator function**; calling it returns a generator (an iterator) without running the body.
- Each `next()` call runs until the next `yield`, then pauses and keeps its local state. When the function ends, `StopIteration` is raised.
- Generators are lazy and use constant memory, so they suit large or infinite sequences. A generator can be consumed only once.

```python
def countdown(n):
    while n > 0:
        yield n
        n -= 1

g = countdown(3)
print(next(g))      # 3
print(list(g))      # [2, 1]
```

## Exceptions

- `try` holds code that may fail; `except` handles a named exception type; `else` runs only if **no** exception occurred; `finally` **always** runs, even after a `return` or an unhandled exception.
- Catch specific exceptions; a bare `except:` also hides `KeyboardInterrupt`. Use `raise` to signal an error.

```python
def parse(s):
    try:
        n = int(s)
    except ValueError:
        print("bad")
    else:
        print("ok", n)
    finally:
        print("done")

parse("42")   # prints: ok 42, then done
parse("x")    # prints: bad, then done
```

## Context managers and `with`

- The `with` statement guarantees cleanup. It calls `__enter__` on entry and `__exit__` on exit, even if an exception is raised.
- Files are the standard example; the file is closed when the block ends.

```python
with open("notes.txt", "w") as f:
    f.write("hello")
print(f.closed)   # True
```

- Custom context managers define `__enter__` and `__exit__`, or use `@contextlib.contextmanager` on a generator.

## Classes and `__init__`

- A class is defined with `class`. The `__init__` method initialises each new instance, and its first parameter, `self`, is the instance.
- Attributes set on `self` belong to the instance; attributes defined in the class body are shared by all instances.

```python
class Dog:
    def __init__(self, name):
        self.name = name

    def speak(self):
        return f"{self.name} says woof"

print(Dog("Rex").speak())   # Rex says woof
```

## `is` versus `==`

- `==` tests **equality of value** (it calls `__eq__`).
- `is` tests **identity**: whether two names refer to the very same object.
- Use `is` for singletons: `x is None`.

```python
x = [1, 2]
y = [1, 2]
z = x
print(x == y)   # True
print(x is y)   # False
print(x is z)   # True
```
