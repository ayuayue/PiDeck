import { expect, test } from "nsh/test";
import { resolveFileIconKind } from "./ui/fileIconMeta";

test("常见编程语言与数据格式映射为独立文件图标类型", () => {
  expect(resolveFileIconKind("src/index.js")).toBe("js");
  expect(resolveFileIconKind("scripts/run.mjs")).toBe("js");
  expect(resolveFileIconKind("src/app.ts")).toBe("ts");
  expect(resolveFileIconKind("types/global.d.ts")).toBe("ts");
  expect(resolveFileIconKind("src/App.jsx")).toBe("jsx");
  expect(resolveFileIconKind("src/App.tsx")).toBe("tsx");
  expect(resolveFileIconKind("package.json")).toBe("json");
  expect(resolveFileIconKind("session.jsonl")).toBe("json");
  expect(resolveFileIconKind("src/Main.java")).toBe("java");
  expect(resolveFileIconKind("build.gradle.kts")).toBe("kotlin");
  expect(resolveFileIconKind("main.py")).toBe("python");
  expect(resolveFileIconKind("src/lib.rs")).toBe("rust");
  expect(resolveFileIconKind("cmd/main.go")).toBe("go");
  expect(resolveFileIconKind("go.mod")).toBe("go");
  expect(resolveFileIconKind("src/core.c")).toBe("c");
  expect(resolveFileIconKind("src/engine.cpp")).toBe("cpp");
  expect(resolveFileIconKind("Program.cs")).toBe("csharp");
});

test("前端框架、样式、配置与资源格式映射正确", () => {
  expect(resolveFileIconKind("src/Home.vue")).toBe("vue");
  expect(resolveFileIconKind("src/Card.svelte")).toBe("svelte");
  expect(resolveFileIconKind("index.html")).toBe("html");
  expect(resolveFileIconKind("styles/main.css")).toBe("css");
  expect(resolveFileIconKind("styles/theme.scss")).toBe("scss");
  expect(resolveFileIconKind("docs/README.md")).toBe("markdown");
  expect(resolveFileIconKind(".github/workflows/ci.yml")).toBe("yaml");
  expect(resolveFileIconKind("Cargo.toml")).toBe("toml");
  expect(resolveFileIconKind("pom.xml")).toBe("xml");
  expect(resolveFileIconKind("migrations/001.sql")).toBe("sql");
  expect(resolveFileIconKind("scripts/deploy.sh")).toBe("shell");
  expect(resolveFileIconKind("scripts/build.ps1")).toBe("shell");
  expect(resolveFileIconKind("index.php")).toBe("php");
  expect(resolveFileIconKind("app.rb")).toBe("ruby");
  expect(resolveFileIconKind("App.swift")).toBe("swift");
  expect(resolveFileIconKind("lib/main.dart")).toBe("dart");
  expect(resolveFileIconKind("assets/logo.svg")).toBe("svg");
  expect(resolveFileIconKind("assets/shot.png")).toBe("image");
  expect(resolveFileIconKind("docs/spec.pdf")).toBe("pdf");
  expect(resolveFileIconKind("data/report.csv")).toBe("table");
  expect(resolveFileIconKind("dist/app.zip")).toBe("archive");
});

test("特殊文件名、Windows 路径、大小写与兜底回退正确", () => {
  expect(resolveFileIconKind("C:\\repo\\Dockerfile")).toBe("docker");
  expect(resolveFileIconKind("docker/Dockerfile.prod")).toBe("docker");
  expect(resolveFileIconKind("docker-compose.dev.yml")).toBe("docker");
  expect(resolveFileIconKind(".gitignore")).toBe("git");
  expect(resolveFileIconKind(".env.local")).toBe("env");
  expect(resolveFileIconKind("package-lock.json")).toBe("lock");
  expect(resolveFileIconKind("pnpm-lock.yaml")).toBe("lock");
  expect(resolveFileIconKind("Cargo.lock")).toBe("lock");
  expect(resolveFileIconKind("Makefile")).toBe("shell");
  expect(resolveFileIconKind("CMakeLists.txt")).toBe("cpp");
  expect(resolveFileIconKind("README")).toBe("markdown");
  expect(resolveFileIconKind("LICENSE")).toBe("text");
  expect(resolveFileIconKind("C:\\repo\\NOTES.TXT")).toBe("text");
  expect(resolveFileIconKind("src/unknown.weirdext")).toBe("default");
  expect(resolveFileIconKind("no_extension_file")).toBe("default");
  expect(resolveFileIconKind("")).toBe("default");
});
