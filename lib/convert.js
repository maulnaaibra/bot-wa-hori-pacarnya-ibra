const HEADER = "const __converted_by_hori = true;\n";

function isHoriNative(code) {
    return /module\.exports\s*=/.test(code) && /\bhandle\b|\bonMessage\b/.test(code) && !/export\s+default/.test(code);
}

function needsConversion(code) {
    if (/^\s*\/\/ \[auto-converted/.test(code) || /^\s*const __converted_by_hori\b/m.test(code)) return false;
    if (isHoriNative(code)) return false;
    return /export\s+default|^\s*import\s[^\n]*from\s|\bev\.on\s*\(|\bfol\s*\[|['"`]\s*\)?\.(import|r)\s*\(\s*\)/m.test(code);
}

function convert(code) {
    let src = code.replace(/^\uFEFF/, "");
    if (src.startsWith("#!")) src = src.replace(/^#!.*\n/, "\n");

    const hoisted = [];

    src = src.replace(/^[ \t]*import\s+([\w$]+)\s*,?\s*(\{[^}]*\})?\s*from\s*['"]([^'"]+)['"];?[ \t]*$/gm,
        (_, def, named, mod) => {
            let out = `const ${def} = (await import(${JSON.stringify(mod)})).default;`;
            if (named) out += `\nconst ${named.replace(/\bas\b/g, ":")} = await import(${JSON.stringify(mod)});`;
            return out;
        });
    src = src.replace(/^[ \t]*import\s+(\{[^}]*\})\s*from\s*['"]([^'"]+)['"];?[ \t]*$/gm,
        (_, named, mod) => `const ${named.replace(/\bas\b/g, ":")} = await import(${JSON.stringify(mod)});`);
    src = src.replace(/^[ \t]*import\s+\*\s+as\s+([\w$]+)\s+from\s*['"]([^'"]+)['"];?[ \t]*$/gm,
        (_, ns, mod) => `const ${ns} = await import(${JSON.stringify(mod)});`);
    src = src.replace(/^[ \t]*import\s*['"]([^'"]+)['"];?[ \t]*$/gm,
        (_, mod) => `await import(${JSON.stringify(mod)});`);

    const BAILEYS = "(?:@?[\\w.-]+\\/)?[\\w.-]*baileys[\\w.-]*";
    src = src.replace(new RegExp(`(?:await\\s+)?import\\(\\s*['"\`]${BAILEYS}['"\`]\\s*\\)`, "gi"), 'require("../lib/baileys")');
    src = src.replace(new RegExp(`require\\(\\s*['"\`]${BAILEYS}['"\`]\\s*\\)`, "gi"), 'require("../lib/baileys")');
    src = src.replace(new RegExp(`(const\\s+(?:[\\w$]+|\\{[^}]*\\}|\\*\\s+as\\s+[\\w$]+))\\s*=\\s*require\\("\\.\\./lib/baileys"\\)\\.default`, "g"), "$1 = require(\"../lib/baileys\")");

    src = src.replace(/\(require\("\.\.\/lib\/baileys"\)\)\.default/g, 'require("../lib/baileys")');
    src = src.replace(/require\("\.\.\/lib\/baileys"\)\.default/g, 'require("../lib/baileys")');

    src = src.replace(/await\s+import\(\s*['"]node-fetch['"]\s*\)/g, "({ default: globalThis.fetch })");
    src = src.replace(/require\(\s*['"]node-fetch['"]\s*\)/g, "globalThis.fetch");

    let defaultName = null;
    src = src.replace(/^[ \t]*export\s+default\s+(async\s+)?function\s*\*?\s*([\w$]+)?\s*\(/m, (_, a, n) => {
        defaultName = n || "__default";
        return `${a || ""}function ${defaultName}(`;
    });
    if (!defaultName) {
        src = src.replace(/^[ \t]*export\s+default\s+/m, () => { defaultName = "__default"; return "const __default = "; });
    }

    src = src.replace(/^[ \t]*export\s+(?=(async\s+function|function|const|let|var|class)\b)/gm, "");
    src = src.replace(/^[ \t]*export\s*\{[^}]*\};?[ \t]*$/gm, "");

    const isEvStyle = /\bev\.on\s*\(/.test(src);
    if (!defaultName && isEvStyle) {
        return {
            code:
`${HEADER}const __compat = require("../lib/compat");
module.exports = __compat.wrap(__filename, async () => {
  return async function __on(__ctx) {
    const { cht, Exp, store, ev, is, sender, id, reply, edit, args, q, text, prefix, cmd,
            isGetProfile, isGroup, isOwner, memories, Data, formatDuration, sleep } = __compat.scope(__ctx);
    await (async () => {
${src}
    })();
  };
});
`,
            kind: "script",
            unknown: findUnknownGlobals(src)
        };
    }
    if (!defaultName && !isEvStyle) {
        return {
            code: `${HEADER}const __compat = require("../lib/compat");\nmodule.exports = __compat.wrap(__filename, async () => {\n${src}\n  return null;\n});\n`,
            kind: "wrapped"
        };
    }

    const ret = defaultName || "on";
    return {
        code:
`${HEADER}const __compat = require("../lib/compat");
module.exports = __compat.wrap(__filename, async () => {
${src}

  return ${ret};
});
`,
        kind: "compat",
        unknown: findUnknownGlobals(src)
    };
}

function convertLib(code) {
    let src = code.replace(/^\uFEFF/, "");
    if (/^\s*(?:export\s+default|export\s|import\s[^\n]*from\s)/m.test(src) === false) return { code: src, changed: false };
    if (/^(?:(?:const|let|var)\s[^\n]*=\s*)?await\s/m.test(src)) {
        throw new Error("lib memakai top-level await, tidak bisa dijadikan CommonJS. Bungkus dalam fungsi async.");
    }
    const names = [];
    src = src.replace(/^[ \t]*import\s+\*\s+as\s+([\w$]+)\s+from\s*['"]([^'"]+)['"];?/gm, (_, n, m) => `const ${n} = require(${JSON.stringify(m)});`);
    src = src.replace(/^[ \t]*import\s+([\w$]+)\s*,?\s*(\{[^}]*\})?\s*from\s*['"]([^'"]+)['"];?/gm, (_, d, n, m) =>
        `const ${d} = (() => { const __m = require(${JSON.stringify(m)}); return __m && __m.default !== undefined ? __m.default : __m; })();` +
        (n ? `\nconst ${n.replace(/\bas\b/g, ":")} = require(${JSON.stringify(m)});` : ""));
    src = src.replace(/^[ \t]*import\s+(\{[^}]*\})\s*from\s*['"]([^'"]+)['"];?/gm, (_, n, m) => `const ${n.replace(/\bas\b/g, ":")} = require(${JSON.stringify(m)});`);
    src = src.replace(/^[ \t]*import\s*['"]([^'"]+)['"];?/gm, (_, m) => `require(${JSON.stringify(m)});`);
    src = src.replace(/^[ \t]*export\s+(async\s+function|function|class|const|let|var)\s+([\w$]+)/gm, (_, k, n) => { names.push(n); return `${k} ${n}`; });
    src = src.replace(/^[ \t]*export\s*\{([^}]*)\};?/gm, (_, list) => { list.split(",").map(x => x.trim()).filter(Boolean).forEach(x => { const [a, b] = x.split(/\s+as\s+/); names.push(b ? `${b}: ${a}` : a); }); return ""; });
    let hasDefault = false;
    src = src.replace(/^[ \t]*export\s+default\s+/m, () => { hasDefault = true; return "const __default = "; });
    src += "\n" + (hasDefault
        ? `module.exports = Object.assign(typeof __default === "function" ? __default : {}, typeof __default === "object" ? __default : {}, { ${names.join(", ")} }, { default: __default });\n`
        : `module.exports = { ${names.join(", ")} };\n`);
    return { code: HEADER + src, changed: true };
}

const PROVIDED = new Set([
    "cht", "Exp", "store", "ev", "is", "sender", "id", "reply", "edit", "args", "q", "text", "prefix", "cmd",
    "isGetProfile", "isGroup", "isOwner", "memories", "Data", "formatDuration", "sleep", "fol",
    "__compat", "__ctx", "__default", "__on", "arguments", "undefined", "async", "await", "of", "get", "set", "static", "from", "as"
]);
const KEYWORDS = new Set(("break case catch class const continue debugger default delete do else export extends finally for function if " +
    "import in instanceof let new return super switch this throw try typeof var void while with yield null true false").split(" "));

function stripLiterals(src) {
    let out = "", i = 0, prev = "";
    const n = src.length;
    const tplStack = [];
    let depth = 0;
    const regexOk = () => /[(,=:[!&|?{};+\-*%<>~^]$/.test(prev.trim() ? prev.trim().slice(-1) : "(") || /(?:^|\W)(return|typeof|case|in|of)$/.test(prev.trim());
    while (i < n) {
        const c = src[i], d = src[i + 1];
        if (c === "/" && d === "/") { while (i < n && src[i] !== "\n") i++; continue; }
        if (c === "/" && d === "*") { i += 2; while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++; i += 2; out += " "; continue; }
        if (c === '"' || c === "'") {
            const q = c; i++;
            while (i < n && src[i] !== q) { if (src[i] === "\\") i++; if (src[i] === "\n") break; i++; }
            i++; out += '""'; prev += '""'; continue;
        }
        if (c === "`") {
            i++; out += '""';
            while (i < n && src[i] !== "`") {
                if (src[i] === "\\") { i += 2; continue; }
                if (src[i] === "$" && src[i + 1] === "{") { tplStack.push(depth); depth++; i += 2; out += " ( "; break; }
                i++;
            }
            if (src[i] === "`") i++;
            prev = out; continue;
        }
        if (c === "{") { depth++; out += c; prev = out; i++; continue; }
        if (c === "}") {
            depth--;
            if (tplStack.length && tplStack[tplStack.length - 1] === depth) {
                tplStack.pop(); out += " ) "; 
                i++;
                while (i < n && src[i] !== "`") {
                    if (src[i] === "\\") { i += 2; continue; }
                    if (src[i] === "$" && src[i + 1] === "{") { tplStack.push(depth); depth++; i += 2; out += " ( "; break; }
                    i++;
                }
                if (src[i] === "`") i++;
                prev = out; continue;
            }
            out += c; prev = out; i++; continue;
        }
        if (c === "/" && regexOk()) {
            let j = i + 1, inClass = false;
            while (j < n && (src[j] !== "/" || inClass) && src[j] !== "\n") { if (src[j] === "\\") j++; else if (src[j] === "[") inClass = true; else if (src[j] === "]") inClass = false; j++; }
            if (src[j] === "/") { j++; while (/[a-z]/i.test(src[j] || "")) j++; i = j; out += " 0 "; prev = out; continue; }
        }
        out += c; if (!/\s/.test(c)) prev = out; i++;
    }
    return out;
}

function findUnknownGlobals(src, extraProvided = []) {
    const code = stripLiterals(src);
    const declared = new Set();
    const addPattern = pat => { for (const m of pat.matchAll(/[A-Za-z_$][\w$]*/g)) declared.add(m[0]); };

    const closeOf = { "{": "}", "[": "]", "(": ")" };
    for (const m of code.matchAll(/\b(?:const|let|var)\s+/g)) {
        let k = m.index + m[0].length;
        for (;;) {
            while (/\s/.test(code[k] || "")) k++;
            if (code[k] === "{" || code[k] === "[") {
                let depth = 0, e = k;
                for (; e < code.length; e++) { if ("{[(".includes(code[e])) depth++; else if ("}])".includes(code[e])) { depth--; if (!depth) break; } }
                addPattern(code.slice(k + 1, e).replace(/[A-Za-z_$][\w$]*\s*:/g, "").replace(/=[^,\]}]*/g, ""));
                k = e + 1;
            } else {
                const id = /^[A-Za-z_$][\w$]*/.exec(code.slice(k, k + 80));
                if (!id) break;
                declared.add(id[0]); k += id[0].length;
            }
            let depth = 0, hitComma = false;
            for (; k < code.length; k++) {
                const ch = code[k];
                if ("{[(".includes(ch)) depth++;
                else if ("}])".includes(ch)) { if (depth === 0) break; depth--; }
                else if (depth === 0 && (ch === ";" || ch === "\n")) break;
                else if (depth === 0 && ch === ",") { hitComma = true; k++; break; }
                else if (depth === 0 && /^\s(?:of|in)\s/.test(code.slice(k, k + 5))) break;
            }
            if (!hitComma) break;
        }
    }
    for (const m of code.matchAll(/\b(?:function\*?|class)\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
    for (const m of code.matchAll(/\bfunction\*?\s*[\w$]*\s*\(([^)]*)\)/g)) addPattern(m[1].replace(/=[^,)]*/g, ""));
    for (const m of code.matchAll(/\(([^()]*)\)\s*=>/g)) addPattern(m[1].replace(/=[^,)]*/g, "").replace(/[A-Za-z_$][\w$]*\s*:/g, ""));
    for (const m of code.matchAll(/\(\s*(\{[^()]*\})\s*\)\s*=>/g)) addPattern(m[1].replace(/[A-Za-z_$][\w$]*\s*:/g, ""));
    for (const m of code.matchAll(/(?<![\w$.)\]])([A-Za-z_$][\w$]*)\s*=>/g)) declared.add(m[1]);
    for (const m of code.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
    for (const m of code.matchAll(/\bfunction\*?\s*[\w$]*\s*\((\s*\{[\s\S]*?\}\s*)\)/g)) addPattern(m[1].replace(/[A-Za-z_$][\w$]*\s*:/g, ""));
    for (const m of code.matchAll(/^\s*(?:async\s+)?(?:static\s+)?([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/gm))
        if (!KEYWORDS.has(m[1]) && !["if", "for", "while", "switch", "catch"].includes(m[1])) { declared.add(m[1]); addPattern(m[2]); }

    const skip = new Set([...PROVIDED, ...extraProvided, ...KEYWORDS, ...Object.getOwnPropertyNames(globalThis)]);
    const unknown = new Map();
    for (const m of code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)/g)) {
        const name = m[1], after = code.slice(m.index + name.length, m.index + name.length + 12), before = code.slice(Math.max(0, m.index - 200), m.index);
        if (skip.has(name) || declared.has(name)) continue;
        if (/^\s*:(?!:)/.test(after) && /[{,]\s*$/.test(before)) continue;  
        if (/^\s*:/.test(after) && /\bcase\s*$/.test(before)) continue;
        if (/\?\.\s*$/.test(before)) continue;
        unknown.set(name, (unknown.get(name) || 0) + 1);
    }
    return [...unknown.keys()];
}

module.exports = { needsConversion, convert, convertLib, isHoriNative, findUnknownGlobals };
