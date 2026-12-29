"""Bounded, local teaching subset of Python. NOT a general Python sandbox.

The trusted desktop starts this program as -I -S -B -u -c <this source>.
Student source is data on stdin; it is parsed to AST and never compiled or
executed by CPython. Only exact scalar/container values and the operations
below are interpreted. No import, attribute access, dynamic callable, or
host I/O is exposed. The main process additionally bounds wall time/output.
"""
import ast
import json
import math
import sys
import time

MAX_SOURCE = 16 * 1024
MAX_FRAME = 128 * 1024
MAX_INPUT = 4096
MAX_INPUTS = 256
MAX_OUTPUT = 63 * 1024  # Leave room for a bounded stderr explanation.
MAX_NODES = 3000
MAX_AST_DEPTH = 48
MAX_STEPS = 100000
MAX_CPU = 2.0
MAX_BITS = 256
MAX_STRING = 4096
MAX_SEQUENCE = 1024
MAX_RANGE = 10000
MAX_CELLS = 4096
MAX_VALUE_BYTES = 64 * 1024
MAX_VALUE_DEPTH = 12
MAX_LOCALS = 128
MAX_LIVE_CELLS = 32768
MAX_LIVE_BYTES = 2 * 1024 * 1024
MAX_CALL_DEPTH = 16

# Optional OS CPU backstop; resource is trusted runner code, inaccessible to
# students. On platforms without it, process_time + parent wall timeout remain.
try:
    import resource
    soft, hard = resource.getrlimit(resource.RLIMIT_CPU)
    cap = min(3, soft) if soft != resource.RLIM_INFINITY else 3
    resource.setrlimit(resource.RLIMIT_CPU, (cap, hard))
except (ImportError, OSError, ValueError, AttributeError):
    pass


class EduError(Exception):
    pass


class Returned(Exception):
    def __init__(self, value):
        self.value = value


class Broken(Exception):
    pass


class Continued(Exception):
    pass


def require(condition, message):
    if not condition:
        raise EduError(message)


def number(value):
    return type(value) in (bool, int, float)


def integer(value):
    return type(value) in (bool, int)


def inspect_value(value):
    """Only exact known built-in values; bound deep size including aliases."""
    cells = 0
    byte_count = 0
    ancestors = set()

    def visit(v, depth):
        nonlocal cells, byte_count
        cells += 1
        require(cells <= MAX_CELLS and depth <= MAX_VALUE_DEPTH, "列表或元组嵌套过大。")
        kind = type(v)
        if kind is bool or v is None:
            byte_count += 8
        elif kind is int:
            require(v.bit_length() <= MAX_BITS, "整数超过教学范围（256位）。")
            byte_count += 32
        elif kind is float:
            require(math.isfinite(v) and abs(v) <= 1e100, "小数超出教学范围。")
            byte_count += 8
        elif kind is str:
            require(len(v) <= MAX_STRING, "字符串超过教学长度（4096字符）。")
            try:
                byte_count += len(v.encode("utf-8"))
            except UnicodeError:
                raise EduError("字符串不是有效的 Unicode 文本。") from None
        elif kind is range:
            try:
                length = len(v)
            except OverflowError:
                raise EduError("range 范围过大（最多10000项）。") from None
            require(length <= MAX_RANGE, "range 范围过大（最多10000项）。")
            byte_count += 96
        elif kind in (list, tuple):
            require(len(v) <= MAX_SEQUENCE and id(v) not in ancestors, "列表过长或存在循环引用。")
            ancestors.add(id(v))
            byte_count += len(v) * 8
            for item in v:
                visit(item, depth + 1)
            ancestors.remove(id(v))
        else:
            raise EduError("教学模式不支持此对象类型。")
        require(byte_count <= MAX_VALUE_BYTES, "组合值超过教学大小上限。")

    visit(value, 0)
    return cells, byte_count


def checked(value):
    inspect_value(value)
    return value


BUILTINS = frozenset((
    "print", "input", "range", "len", "int", "float", "str", "bool", "abs",
    "min", "max", "sum", "sorted", "round", "list", "tuple", "all", "any",
    "enumerate", "zip", "ord", "chr",
))
FORBIDDEN_NAMES = frozenset((
    "open", "eval", "exec", "compile", "getattr", "setattr", "delattr", "hasattr",
    "globals", "locals", "vars", "dir", "type", "object", "super", "help",
    "breakpoint", "memoryview", "classmethod", "staticmethod", "property",
    "os", "sys", "builtins", "subprocess", "socket",
))
ALLOWED = (
    ast.Module, ast.Expr, ast.Assign, ast.AugAssign, ast.If, ast.For, ast.While,
    ast.Break, ast.Continue, ast.Pass, ast.FunctionDef, ast.Return,
    ast.arguments, ast.arg, ast.Name, ast.Load, ast.Store, ast.Constant,
    ast.List, ast.Tuple, ast.Subscript, ast.Slice, ast.Call, ast.keyword,
    ast.BinOp, ast.UnaryOp, ast.BoolOp, ast.Compare, ast.IfExp, ast.JoinedStr,
    ast.FormattedValue, ast.Add, ast.Sub, ast.Mult, ast.Div, ast.FloorDiv,
    ast.Mod, ast.Pow, ast.UAdd, ast.USub, ast.Not, ast.And, ast.Or,
    ast.Eq, ast.NotEq, ast.Lt, ast.LtE, ast.Gt, ast.GtE, ast.In, ast.NotIn,
    ast.Is, ast.IsNot,
)


def allowed_name(name, binding=False):
    require(isinstance(name, str) and len(name) <= 64 and name.isidentifier()
            and not name.startswith("_") and "__" not in name
            and name not in FORBIDDEN_NAMES, "教学模式禁止该名称或反射操作。")
    if binding:
        require(name not in BUILTINS, "不可覆盖教学内建函数。")


def validate_target(node):
    if type(node) is ast.Name:
        allowed_name(node.id, True)
    elif type(node) in (ast.List, ast.Tuple):
        for elem in node.elts:
            validate_target(elem)
    elif type(node) is ast.Subscript:
        require(type(node.slice) is not ast.Slice, "只支持单个列表元素赋值。")
    else:
        raise EduError("教学模式不支持这种赋值。")


def validate_program(tree):
    functions = {}
    for node in tree.body:
        if type(node) is ast.FunctionDef:
            allowed_name(node.name, True)
            require(node.name not in functions, "函数名不能重复定义。")
            functions[node.name] = node
    stack = [(tree, None, 0, False, False)]
    count = 0
    while stack:
        node, parent, depth, in_function, in_loop = stack.pop()
        count += 1
        require(count <= MAX_NODES and depth <= MAX_AST_DEPTH, "代码结构过大或嵌套过深。")
        require(type(node) in ALLOWED, "教学模式不支持该语法（第%d行）。" % getattr(node, "lineno", 1))
        kind = type(node)
        if kind is ast.Name:
            allowed_name(node.id, type(node.ctx) is ast.Store)
            if type(node.ctx) is ast.Store:
                require(node.id not in functions, "不可覆盖自定义函数名。")
        elif kind is ast.Constant:
            # Validate dangerous constants even in a branch never executed.
            checked(node.value)
        elif kind is ast.Call:
            require(type(node.func) is ast.Name and node.func.id in BUILTINS.union(functions),
                    "调用只支持明确允许的教学内建函数和自定义函数。")
            require(len(node.args) <= 32, "函数参数过多。")
            if node.keywords:
                names = [k.arg for k in node.keywords]
                require(node.func.id == "print" and len(set(names)) == len(names)
                        and all(n in ("sep", "end", "flush") for n in names),
                        "仅 print 支持 sep、end、flush 命名参数。")
        elif kind is ast.FunctionDef:
            args = node.args
            require(parent is tree and not node.decorator_list and node.returns is None
                    and not node.type_comment and not getattr(node, "type_params", [])
                    and not args.posonlyargs and not args.kwonlyargs and args.vararg is None
                    and args.kwarg is None and not args.defaults and not args.kw_defaults
                    and len(args.args) <= 16, "只支持顶层普通位置参数的教学函数。")
            names = [a.arg for a in args.args]
            require(len(set(names)) == len(names), "函数参数名不能重复。")
            for arg in args.args:
                allowed_name(arg.arg, True)
                require(arg.arg not in functions and arg.annotation is None, "函数参数不支持注解或覆盖函数。")
            in_function, in_loop = True, False
        elif kind is ast.Return:
            require(in_function, "return 只能用于函数中。")
        elif kind in (ast.Break, ast.Continue):
            require(in_loop, "break / continue 只能用于循环中。")
        elif kind is ast.Assign:
            for target in node.targets:
                validate_target(target)
        elif kind is ast.For:
            validate_target(node.target)
        elif kind is ast.AugAssign:
            require(type(node.target) in (ast.Name, ast.Subscript), "不支持复杂的增量赋值。")
            validate_target(node.target)
        elif kind is ast.FormattedValue:
            require(node.format_spec is None and node.conversion in (-1, 115, 114),
                    "f 字符串只支持普通插值，不支持格式表达式。")
        for child in ast.iter_child_nodes(node):
            loop = in_loop
            if kind in (ast.For, ast.While):
                loop = in_loop or child in node.body
            stack.append((child, node, depth + 1, in_function, loop))


def positional(args, low, high=None):
    require(low <= len(args) <= (low if high is None else high), "函数参数数量不正确。")


def iterable(value):
    checked(value)
    require(type(value) in (str, list, tuple, range), "只能遍历字符串、列表、元组或 range。")
    return value


def numeric_pair(left, right):
    require(number(left) and number(right), "该运算只支持数字。")


def unary(operator, value):
    if operator is ast.Not:
        return not value
    require(number(value), "正负号只支持数字。")
    return checked(+value if operator is ast.UAdd else -value)


def binary(operator, left, right):
    checked(left)
    checked(right)
    if operator is ast.Add:
        if number(left) and number(right):
            return checked(left + right)
        require(type(left) is type(right) and type(left) in (str, list, tuple), "加法两侧类型不匹配。")
        limit = MAX_STRING if type(left) is str else MAX_SEQUENCE
        require(len(left) + len(right) <= limit, "拼接结果过长。")
        return checked(left + right)
    if operator is ast.Mult:
        if number(left) and number(right):
            return checked(left * right)
        if integer(left):
            left, right = right, left
        require(type(left) in (str, list, tuple) and integer(right), "乘法两侧类型不匹配。")
        limit = MAX_STRING if type(left) is str else MAX_SEQUENCE
        require(abs(right) <= MAX_STRING and len(left) * max(0, right) <= limit, "重复结果过长。")
        return checked(left * right)
    numeric_pair(left, right)
    if operator is ast.Sub:
        return checked(left - right)
    if operator is ast.Div:
        return checked(left / right)
    if operator is ast.FloorDiv:
        return checked(left // right)
    if operator is ast.Mod:
        return checked(left % right)
    if operator is ast.Pow:
        require(abs(right) <= 128, "幂指数超出教学范围。")
        if integer(left) and integer(right) and right >= 0:
            require(abs(left).bit_length() * right <= MAX_BITS * 2, "幂运算结果过大。")
        return checked(left ** right)
    raise EduError("教学模式不支持此运算。")


def compare(operator, left, right):
    checked(left)
    checked(right)
    if operator is ast.Eq:
        return left == right
    if operator is ast.NotEq:
        return left != right
    if operator is ast.Lt:
        return left < right
    if operator is ast.LtE:
        return left <= right
    if operator is ast.Gt:
        return left > right
    if operator is ast.GtE:
        return left >= right
    if operator in (ast.In, ast.NotIn):
        yes = left in iterable(right)
        return yes if operator is ast.In else not yes
    if operator in (ast.Is, ast.IsNot):
        require(left is None or right is None or type(left) is bool or type(right) is bool,
                "is 只用于 None 或布尔值的判断。")
        yes = left is right
        return yes if operator is ast.Is else not yes
    raise EduError("教学模式不支持此比较。")


class Interpreter:
    def __init__(self):
        self.steps = 0
        self.cpu_start = time.process_time()
        self.output_bytes = 0
        self.inputs = 0
        self.call_depth = 0
        self.functions = {}
        self.envs = [{}]

    def validate_live(self):
        # Mutating an aliased child can enlarge a distant ancestor. Recheck
        # every live root and aggregate resource budget, not just the child.
        cells = 0
        payload = 0
        for scope in self.envs:
            for value in scope.values():
                n, size = inspect_value(value)
                cells += n
                payload += size
                require(cells <= MAX_LIVE_CELLS and payload <= MAX_LIVE_BYTES,
                        "变量整体大小超过教学上限。")
        self.tick()

    def augmented(self, op, left, right):
        result = binary(op, left, right)
        if type(left) is list and op in (ast.Add, ast.Mult):
            # Preserve normal Python list += / *= alias semantics.
            left[:] = result
            self.validate_live()
            return checked(left)
        return result

    def tick(self, cost=1):
        self.steps += cost
        require(self.steps <= MAX_STEPS and time.process_time() - self.cpu_start <= MAX_CPU,
                "程序超过教学执行步数或 CPU 时间，请检查循环。")

    def output(self, text):
        data = text.encode("utf-8")
        require(self.output_bytes + len(data) <= MAX_OUTPUT, "输出超过教学字节上限。")
        self.output_bytes += len(data)
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()

    def input_line(self, prompt):
        require(self.inputs < MAX_INPUTS, "输入次数超过教学上限。")
        self.inputs += 1
        if prompt:
            self.output(prompt)
        data = sys.stdin.buffer.readline(MAX_INPUT + 2)
        require(bool(data), "输入已结束，请提供所需数据。")
        if data.endswith(b"\n"):
            data = data[:-1]
            if data.endswith(b"\r"):
                data = data[:-1]
        require(len(data) <= MAX_INPUT, "单次输入超过4096字节。")
        return checked(data.decode("utf-8"))

    def index(self, node, env):
        if type(node) is ast.Slice:
            bounds = [self.expression(n, env) if n is not None else None for n in (node.lower, node.upper, node.step)]
            require(all(n is None or integer(n) for n in bounds), "切片索引必须为整数。")
            require(bounds[2] != 0, "切片步长不能为零。")
            return slice(*bounds)
        value = self.expression(node, env)
        require(integer(value), "索引必须为整数。")
        return value

    def bind(self, target, value, env):
        self.tick()
        checked(value)
        kind = type(target)
        if kind is ast.Name:
            require(target.id in env or len(env) < MAX_LOCALS, "变量数量超过教学上限。")
            env[target.id] = value
            self.validate_live()
        elif kind in (ast.List, ast.Tuple):
            seq = iterable(value)
            require(len(seq) == len(target.elts), "拆包赋值数量不一致。")
            for child, item in zip(target.elts, seq):
                self.bind(child, item, env)
        elif kind is ast.Subscript:
            container = self.expression(target.value, env)
            require(type(container) is list, "仅可修改列表元素。")
            index = self.index(target.slice, env)
            require(integer(index), "仅支持单个列表元素赋值。")
            checked(container)
            container[index] = value
            checked(container)
            self.validate_live()
        else:
            raise EduError("不支持该赋值目标。")

    def expression(self, node, env):
        self.tick()
        kind = type(node)
        if kind is ast.Constant:
            return checked(node.value)
        if kind is ast.Name:
            require(node.id in env, "变量尚未赋值，函数不能作为普通对象使用。")
            return checked(env[node.id])
        if kind in (ast.List, ast.Tuple):
            require(len(node.elts) <= MAX_SEQUENCE, "列表或元组过长。")
            values = [self.expression(v, env) for v in node.elts]
            return checked(values if kind is ast.List else tuple(values))
        if kind is ast.BinOp:
            return binary(type(node.op), self.expression(node.left, env), self.expression(node.right, env))
        if kind is ast.UnaryOp:
            return unary(type(node.op), self.expression(node.operand, env))
        if kind is ast.BoolOp:
            value = self.expression(node.values[0], env)
            for item in node.values[1:]:
                if (type(node.op) is ast.And and not value) or (type(node.op) is ast.Or and value):
                    break
                value = self.expression(item, env)
            return checked(value)
        if kind is ast.Compare:
            left = self.expression(node.left, env)
            for operator, rhs in zip(node.ops, node.comparators):
                right = self.expression(rhs, env)
                if not compare(type(operator), left, right):
                    return False
                left = right
            return True
        if kind is ast.IfExp:
            return self.expression(node.body if self.expression(node.test, env) else node.orelse, env)
        if kind is ast.Subscript:
            container = iterable(self.expression(node.value, env))
            index = self.index(node.slice, env)
            return checked(checked(container)[index])
        if kind is ast.Call:
            args = [self.expression(v, env) for v in node.args]
            kw = {v.arg: self.expression(v.value, env) for v in node.keywords}
            # Arguments may mutate shared lists during evaluation; revalidate
            # all immediately before passing them to any native operation.
            for value in args + list(kw.values()):
                checked(value)
            return checked(self.call(node.func.id, args, kw))
        if kind is ast.JoinedStr:
            chunks = []
            length = 0
            for part in node.values:
                if type(part) is ast.FormattedValue:
                    value = self.expression(part.value, env)
                    text = repr(value) if part.conversion == 114 else str(value)
                else:
                    text = self.expression(part, env)
                length += len(text)
                require(length <= MAX_STRING, "f 字符串结果过长。")
                chunks.append(text)
            return checked("".join(chunks))
        raise EduError("不支持该表达式。")

    def call(self, name, args, kw):
        if name in self.functions:
            function = self.functions[name]
            positional(args, len(function.args.args))
            require(self.call_depth < MAX_CALL_DEPTH, "函数递归层级超过教学上限。")
            self.call_depth += 1
            local = dict(zip((a.arg for a in function.args.args), args))
            self.envs.append(local)
            try:
                self.validate_live()
                self.block(function.body, local)
            except Returned as result:
                return checked(result.value)
            finally:
                self.envs.pop()
                self.call_depth -= 1
            return None
        if name == "print":
            sep = kw.get("sep", " ")
            end = kw.get("end", "\n")
            flush = kw.get("flush", True)
            require((sep is None or type(sep) is str) and (end is None or type(end) is str)
                    and type(flush) is bool, "print 参数类型不正确。")
            sep = " " if sep is None else sep
            end = "\n" if end is None else end
            parts = [str(x) for x in args]
            require(sum(len(x) for x in parts) + max(0, len(parts)-1) * len(sep) + len(end) <= MAX_OUTPUT,
                    "输出超过教学字节上限。")
            self.output(sep.join(parts) + end)
            return None
        if name == "input":
            positional(args, 0, 1)
            return self.input_line(str(args[0]) if args else "")
        if name == "range":
            positional(args, 1, 3)
            require(all(integer(v) for v in args), "range 只支持整数。")
            return checked(range(*args))
        if name == "len":
            positional(args, 1)
            return len(iterable(args[0]))
        if name == "int":
            positional(args, 0, 2)
            if not args:
                return 0
            v = args[0]
            require(number(v) or (type(v) is str and len(v) <= 128), "int 转换内容过大或类型错误。")
            if len(args) == 2:
                require(type(v) is str and integer(args[1]) and (args[1] == 0 or 2 <= args[1] <= 36),
                        "int 进制参数不正确。")
            return checked(int(*args))
        if name == "float":
            positional(args, 0, 1)
            if args:
                require(number(args[0]) or (type(args[0]) is str and len(args[0]) <= 128),
                        "float 转换内容过大或类型错误。")
            return checked(float(*args))
        if name == "str":
            positional(args, 0, 1)
            return checked(str(*args))
        if name == "bool":
            positional(args, 0, 1)
            return bool(*args)
        if name == "abs":
            positional(args, 1)
            require(number(args[0]), "abs 只支持数字。")
            return checked(abs(args[0]))
        if name in ("min", "max"):
            positional(args, 1, 32)
            seq = iterable(args[0]) if len(args) == 1 else args
            require(bool(seq), "min/max 不支持空序列。")
            return checked(min(seq) if name == "min" else max(seq))
        if name == "sum":
            positional(args, 1, 2)
            total = args[1] if len(args) == 2 else 0
            require(number(total), "sum 只支持数字。")
            for v in iterable(args[0]):
                self.tick()
                numeric_pair(total, v)
                total = checked(total + v)
            return total
        if name in ("list", "tuple", "sorted"):
            positional(args, 1 if name == "sorted" else 0, 1)
            seq = iterable(args[0]) if args else ()
            require(len(seq) <= MAX_SEQUENCE, "转换或排序结果过长。")
            if name == "sorted":
                return checked(sorted(seq))
            return checked(list(seq) if name == "list" else tuple(seq))
        if name == "round":
            positional(args, 1, 2)
            require(number(args[0]) and (len(args) == 1 or (integer(args[1]) and abs(args[1]) <= 100)),
                    "round 数字或小数位参数不正确。")
            return checked(round(*args))
        if name in ("all", "any"):
            positional(args, 1)
            seq = iterable(args[0])
            return all(seq) if name == "all" else any(seq)
        if name == "enumerate":
            positional(args, 1, 2)
            seq = iterable(args[0])
            start = args[1] if len(args) == 2 else 0
            require(integer(start) and len(seq) <= MAX_SEQUENCE, "enumerate 范围过大或起始值无效。")
            # Eager, bounded teaching iterable rather than exposing a native iterator.
            return checked(list(enumerate(seq, start)))
        if name == "zip":
            positional(args, 1, 8)
            seqs = [iterable(x) for x in args]
            require(min(map(len, seqs)) <= MAX_SEQUENCE, "zip 结果过长。")
            return checked(list(zip(*seqs)))
        if name == "ord":
            positional(args, 1)
            require(type(args[0]) is str and len(args[0]) == 1, "ord 需要一个字符。")
            return ord(args[0])
        if name == "chr":
            positional(args, 1)
            require(integer(args[0]) and 0 <= args[0] <= 0x10ffff and not 0xd800 <= args[0] <= 0xdfff,
                    "chr 字符码不合法。")
            return chr(args[0])
        raise EduError("函数尚未定义或不在教学白名单内。")

    def block(self, nodes, env):
        for node in nodes:
            self.tick()
            kind = type(node)
            if kind is ast.Expr:
                self.expression(node.value, env)
            elif kind is ast.Assign:
                value = self.expression(node.value, env)
                for target in node.targets:
                    self.bind(target, value, env)
            elif kind is ast.AugAssign:
                if type(node.target) is ast.Name:
                    left = self.expression(node.target, env)
                    self.bind(node.target, self.augmented(type(node.op), left, self.expression(node.value, env)), env)
                else:
                    container = self.expression(node.target.value, env)
                    require(type(container) is list, "只支持列表元素增量赋值。")
                    index = self.index(node.target.slice, env)
                    left = checked(container[index])
                    right = self.expression(node.value, env)
                    checked(container)
                    container[index] = self.augmented(type(node.op), left, right)
                    checked(container)
                    self.validate_live()
            elif kind is ast.If:
                self.block(node.body if self.expression(node.test, env) else node.orelse, env)
            elif kind is ast.For:
                broke = False
                for value in iterable(self.expression(node.iter, env)):
                    self.tick()
                    self.bind(node.target, value, env)
                    try:
                        self.block(node.body, env)
                    except Continued:
                        continue
                    except Broken:
                        broke = True
                        break
                if not broke:
                    self.block(node.orelse, env)
            elif kind is ast.While:
                broke = False
                while self.expression(node.test, env):
                    self.tick()
                    try:
                        self.block(node.body, env)
                    except Continued:
                        continue
                    except Broken:
                        broke = True
                        break
                if not broke:
                    self.block(node.orelse, env)
            elif kind is ast.Break:
                raise Broken()
            elif kind is ast.Continue:
                raise Continued()
            elif kind is ast.Return:
                raise Returned(self.expression(node.value, env) if node.value is not None else None)
            elif kind is ast.FunctionDef:
                self.functions[node.name] = node
            elif kind is ast.Pass:
                continue
            else:
                raise EduError("不支持该语句。")


def json_object(pairs):
    out = {}
    for key, value in pairs:
        require(key not in out, "源码请求字段重复。")
        out[key] = value
    return out


def run():
    frame = sys.stdin.buffer.readline(MAX_FRAME + 1)
    require(len(frame) <= MAX_FRAME and frame.endswith(b"\n"), "源码请求帧过长或不完整。")
    data = json.loads(frame.decode("utf-8"), object_pairs_hook=json_object)
    require(type(data) is dict and set(data) == {"source"} and type(data["source"]) is str,
            "源码请求必须仅包含文本 source。")
    source = data["source"]
    require(len(source.encode("utf-8")) <= MAX_SOURCE, "源码超过16 KiB教学上限。")
    tree = ast.parse(source, mode="exec")
    validate_program(tree)
    interpreter = Interpreter()
    interpreter.block(tree.body, interpreter.envs[0])


def main():
    try:
        run()
        return 0
    except EduError as exc:
        message = str(exc)
    except SyntaxError as exc:
        message = "语法错误（第%d行）。请检查缩进、括号与教学支持语法。" % (exc.lineno or 1)
    except (ZeroDivisionError, IndexError, OverflowError, ValueError, TypeError, RecursionError, UnicodeError):
        message = "运算、索引或输入不正确，或超过教学范围。"
    except (MemoryError, OSError):
        message = "本机教学运行资源不足或输入输出失败。"
    except (Returned, Broken, Continued):
        message = "控制语句不在有效的函数或循环内。"
    except Exception:
        message = "教学解释器遇到不支持的操作。"
    # No tracebacks or filesystem/interpreter internals in student output.
    try:
        sys.stderr.buffer.write(("教学Python：" + message + "\n").encode("utf-8"))
        sys.stderr.buffer.flush()
    except (OSError, UnicodeError):
        pass
    return 2


if __name__ == "__main__":
    sys.exit(main())
