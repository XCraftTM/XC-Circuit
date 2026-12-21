//! TypeScript block files: types are stripped with oxc, nothing is type-checked
//! (your code editor does that with the `@xc-circuit/sdk` types).

use std::path::Path;

use anyhow::{Result, bail};
use oxc::allocator::Allocator;
use oxc::ast::ast::{ImportDeclarationSpecifier, Statement};
use oxc::codegen::Codegen;
use oxc::parser::Parser;
use oxc::semantic::SemanticBuilder;
use oxc::span::SourceType;
use oxc::transformer::{TransformOptions, Transformer};

/// Converts a `.ts` (or `.js`) block file to plain JavaScript.
pub fn to_javascript(path: &Path, source: &str) -> Result<String> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path).unwrap_or_else(|_| SourceType::ts());
    let parsed = Parser::new(&allocator, source, source_type).parse();
    if let Some(e) = parsed.diagnostics.first() {
        bail!("{e}");
    }
    let mut program = parsed.program;
    let scoping = SemanticBuilder::new().build(&program).semantic.into_scoping();
    let out = Transformer::new(&allocator, path, &TransformOptions::default()).build_with_scoping(scoping, &mut program);
    if let Some(e) = out.diagnostics.first() {
        bail!("{e}");
    }
    Ok(imports_to_require(&Codegen::new().build(&program).code))
}

/// AST-aware conversion of ES `import` declarations to CommonJS `require(...)`:
/// handles single-line, multi-line, renamed (`as`), default + named, namespace
/// (`* as ns`), and side-effect (`import "x"`) imports without ever touching
/// comments, strings, or template literals.
pub fn imports_to_require(code: &str) -> String {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, code, SourceType::mjs()).parse();
    let mut replacements: Vec<(usize, usize, String)> = Vec::new();
    for stmt in &parsed.program.body {
        let Statement::ImportDeclaration(decl) = stmt else { continue };
        let module = decl
            .source
            .value
            .as_str()
            .and_then(|s| serde_json::to_string(s).ok())
            .unwrap_or_else(|| code[decl.source.span.start as usize..decl.source.span.end as usize].to_string());
        let Some(specifiers) = &decl.specifiers else {
            replacements.push((decl.span.start as usize, decl.span.end as usize, format!("require({module});")));
            continue;
        };
        if specifiers.is_empty() {
            replacements.push((decl.span.start as usize, decl.span.end as usize, format!("require({module});")));
            continue;
        }
        let mut default_local: Option<String> = None;
        let mut namespace_local: Option<String> = None;
        let mut named: Vec<String> = Vec::new();
        for spec in specifiers {
            match spec {
                ImportDeclarationSpecifier::ImportDefaultSpecifier(s) => {
                    default_local = Some(s.local.name.to_string());
                }
                ImportDeclarationSpecifier::ImportNamespaceSpecifier(s) => {
                    namespace_local = Some(s.local.name.to_string());
                }
                ImportDeclarationSpecifier::ImportSpecifier(s) => {
                    let imported = s.imported.name();
                    let local = s.local.name.as_str();
                    if imported == local {
                        named.push(local.to_string());
                    } else {
                        named.push(format!("{imported}: {local}"));
                    }
                }
            }
        }
        let mut parts: Vec<String> = Vec::new();
        if let Some(def) = default_local {
            parts.push(format!("const {def} = (m => m && m.default ? m.default : m)(require({module}));"));
        }
        if let Some(ns) = namespace_local {
            parts.push(format!("const {ns} = require({module});"));
        }
        if !named.is_empty() {
            parts.push(format!("const {{ {} }} = require({module});", named.join(", ")));
        }
        replacements.push((decl.span.start as usize, decl.span.end as usize, parts.join(" ")));
    }
    if replacements.is_empty() {
        return code.to_string();
    }
    let mut out = code.to_string();
    for (start, end, replacement) in replacements.into_iter().rev() {
        if start <= end && end <= out.len() && out.is_char_boundary(start) && out.is_char_boundary(end) {
            out.replace_range(start..end, &replacement);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_types_and_rewrites_imports() {
        let src = r#"
            import { defineBlock } from "@xc-circuit/sdk";
            interface Fields { name: string }
            export default defineBlock({
              id: "t.greet", name: "Greet", description: "d", author: "a", version: "1.0.0", kind: "value",
              fields: { name: { type: "text" } },
              outputs: { text: { type: "text" } },
              run({ fields }: { fields: Fields }): { text: string } {
                const n: string = fields.name;
                return { text: `Hi ${n}` };
              },
            });
        "#;
        let js = to_javascript(Path::new("greet.ts"), src).unwrap();
        assert!(js.contains("require(\"@xc-circuit/sdk\")"), "{js}");
        assert!(!js.contains("interface") && !js.contains(": string"), "{js}");
    }

    #[test]
    fn rewrites_multiline_and_complex_imports_without_touching_strings() {
        let src = r#"
            import {
              alpha,
              beta as b,
            } from "pkg-named";
            import def, { gamma as g } from "pkg-mix";
            import * as ns from "pkg-ns";
            import "pkg-side";
            const msg = `
import { fake } from "not-an-import";
`;
        "#;
        let js = imports_to_require(src);
        assert!(js.contains(r#"const { alpha, beta: b } = require("pkg-named");"#), "{js}");
        assert!(js.contains(r#"const def = (m => m && m.default ? m.default : m)(require("pkg-mix")); const { gamma: g } = require("pkg-mix");"#), "{js}");
        assert!(js.contains(r#"const ns = require("pkg-ns");"#), "{js}");
        assert!(js.contains(r#"require("pkg-side");"#), "{js}");
        assert!(js.contains(r#"import { fake } from "not-an-import";"#), "template literal must stay intact: {js}");
    }

    #[test]
    fn reports_syntax_errors() {
        assert!(to_javascript(Path::new("bad.ts"), "export default { run( { }").is_err());
    }
}
