// Ready-made examples for the Change intelligence and Rehearse pages, and a plain guide to each kind of edit.
// The Flask examples name real code at the pinned commit; each was run and checked to give a useful answer.

const isTest = (p) => /(^|\/)(tests?|testing)\//.test(p) || /(^|\/)test_[^/]*\.py$|_test\.py$/.test(p);
const isNoise = (p) => /(^|\/)(docs|examples?|scripts|benchmarks?)\//.test(p) || /(__init__|conftest|setup|conf)\.py$/.test(p);
const base = (p) => p.split("/").pop();

/** For each kind of edit: a tiny before/after, and what it does to the rest of the code. */
export const OPERATION_GUIDE = {
  add_required_parameter: {
    before: "def greet(name):", after: "def greet(name, language):",
    effect: "Every place that calls it must now pass the new value. Old calls stop with an error.",
  },
  remove_parameter: {
    before: "def greet(name, loud):", after: "def greet(name):",
    effect: "Every call that still passes the removed value stops with an error.",
  },
  change_default_parameter: {
    before: "def connect(timeout=5):", after: "def connect(timeout=30):",
    effect: "Nothing crashes, but every call that relied on the old default now quietly behaves differently.",
  },
  rename_symbol: {
    before: "def load_app():", after: "def load_application():",
    effect: "Every import and call that uses the old name stops working until it is renamed too.",
  },
  remove_symbol: {
    before: "def old_helper(): ...", after: "(deleted)",
    effect: "Everything that still uses it breaks. Check that nothing does before deleting.",
  },
  change_return: {
    before: "return True", after: "return \"on\"",
    effect: "Callers still run, but they receive something different and may take the wrong decision.",
  },
  change_exception: {
    before: "raise ValueError(...)", after: "raise ConfigError(...)",
    effect: "Code that catches the old error no longer catches it, so the error travels further up.",
  },
  change_inheritance: {
    before: "class Tag:", after: "class Tag(ABC):",
    effect: "Every class built on this one inherits the new behaviour, wanted or not.",
  },
  remove_dependency: {
    before: "import yaml", after: "(import removed)",
    effect: "Anything in this file, or importing the name through this file, loses it.",
  },
  change_control_flow: {
    before: "if user.active:", after: "if user.active and user.verified:",
    effect: "The same inputs can now take another path. Tests that check the result are the best safety net.",
  },
  change_public_interface: {
    before: "class Client:  # get(), post()", after: "class Client:  # fetch(), send()",
    effect: "Code inside and outside the project that uses the public names has to follow.",
  },
};

const FLASK_CHANGES = [
  {
    title: "Return something different", tag: "change a result",
    path: "src/flask/helpers.py", symbol: "get_debug_flag", operation: "change_return",
    before: "return bool(val and val.lower() not in {\"0\", \"false\", \"no\"})",
    after: "return val  # the raw text, for example \"false\"",
    story: "The text \"false\" counts as true in Python, so callers would switch debug mode on by mistake.",
  },
  {
    title: "Add a required parameter to a constructor", tag: "add a parameter",
    path: "src/flask/blueprints.py", symbol: "Blueprint::__init__", operation: "add_required_parameter",
    before: "def __init__(self, name, import_name, static_folder=None, ...)",
    after: "def __init__(self, name, import_name, version, static_folder=None, ...)",
    story: "Every Flask app that creates a Blueprint(...) would have to pass the new version value.",
  },
  {
    title: "Rename an error class", tag: "rename",
    path: "src/flask/cli.py", symbol: "NoAppException", operation: "rename_symbol",
    before: "class NoAppException(click.UsageError):",
    after: "class AppNotFoundError(click.UsageError):",
    story: "Every function that raises or catches the old name must be updated.",
  },
  {
    title: "Change a base class", tag: "inheritance",
    path: "src/flask/json/tag.py", symbol: "JSONTag", operation: "change_inheritance",
    before: "class JSONTag:",
    after: "class JSONTag(abc.ABC):",
    story: "Many small tag classes are built on JSONTag, so all of them change with it.",
  },
  {
    title: "Delete a helper function", tag: "delete",
    path: "src/flask/helpers.py", symbol: "get_load_dotenv", operation: "remove_symbol",
    before: "def get_load_dotenv(default=True): ...",
    after: "(deleted)",
    story: "Is it still used anywhere? The answer lists who still calls it.",
  },
  {
    title: "Change a condition", tag: "logic",
    path: "src/flask/sessions.py", symbol: "SessionInterface::should_set_cookie", operation: "change_control_flow",
    before: "return session.modified or (session.permanent and app.config[\"SESSION_REFRESH_EACH_REQUEST\"])",
    after: "return session.modified",
    story: "Login cookies would no longer be refreshed on every request. No call breaks, but behaviour changes.",
  },
  {
    title: "Say it in one sentence", tag: "in words",
    intent: "change what render_template returns",
    story: "No form to fill in: the tool finds the function named in the sentence.",
  },
  {
    title: "Paste a real patch", tag: "git diff", patch: true,
    story: "A real diff that edits two files at once: it deletes one helper, adds another and updates the code that used it.",
  },
];

const FLASK_REHEARSALS = [
  { title: "One file", what: "Change how blueprints work", seeds: ["src/flask/blueprints.py"] },
  { title: "Two files together", what: "Change how login sessions are stored", seeds: ["src/flask/sessions.py", "src/flask/json/tag.py"] },
  { title: "Three files together", what: "Change how settings are read when the app starts", seeds: ["src/flask/config.py", "src/flask/cli.py", "src/flask/helpers.py"] },
];

/** Source functions used most often by other code in the project, most used first. */
export function busyFunctions(graph, limit = 3) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const uses = new Map();
  for (const e of graph.edges) {
    const t = byId.get(e.target);
    if (e.relation !== "CALLS" || !t || t.kind === "file" || !t.qualified_name || isTest(t.path) || isNoise(t.path)) continue;
    uses.set(t.id, (uses.get(t.id) || 0) + 1);
  }
  const seen = new Set();
  return [...uses].sort((a, b) => b[1] - a[1]).map(([id]) => byId.get(id))
    .filter((n) => !seen.has(n.path + n.qualified_name) && seen.add(n.path + n.qualified_name)).slice(0, limit);
}

const GENERIC = [["Add a required parameter", "add a parameter", "add_required_parameter"], ["Return something different", "change a result", "change_return"], ["Rename a function", "rename", "rename_symbol"]];

/** Examples for this project; only those whose code exists in the graph. */
export function changeExamples(repo, graph) {
  const has = (path, symbol) => graph.nodes.some((n) => n.path === path && n.qualified_name === symbol);
  if (repo === "pallets/flask") return FLASK_CHANGES.filter((x) => !x.symbol || has(x.path, x.symbol));
  const top = busyFunctions(graph);
  if (!top.length) return [];
  return GENERIC.map(([title, tag, operation], i) => {
    const n = top[i % top.length];
    return { title, tag, operation, path: n.path, symbol: n.qualified_name, story: `${n.qualified_name} is one of the most used functions in this project.` };
  });
}

/** One-file and several-file practice runs for this project. */
export function rehearsalExamples(repo, graph, seed) {
  const files = new Set(graph.nodes.filter((n) => n.kind === "file").map((n) => n.path));
  if (repo === "pallets/flask") return FLASK_REHEARSALS.filter((x) => x.seeds.every((s) => files.has(s)));
  const order = [...new Set([seed, ...busyFunctions(graph, 40).map((n) => n.path)])].filter((p) => files.has(p) && !isTest(p) && !isNoise(p));
  const make = (title, n) => ({ title, what: order.slice(0, n).map(base).join(" + "), seeds: order.slice(0, n) });
  return [make("One file", 1), make("Two files together", 2), make("Three files together", 3)].filter((x, i) => x.seeds.length === i + 1);
}
