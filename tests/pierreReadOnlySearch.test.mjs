import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function loadSearchModule() {
	return loadTsCommonJs("src/renderer/src/components/app/PierreReadOnlySearchBar.tsx", {
		stubs: {
			react: {
				useCallback: (fn) => fn,
				useEffect: () => {},
				useMemo: (fn) => fn(),
				useRef: (init) => ({ current: init }),
				useState: (init) => [typeof init === "function" ? init() : init, () => {}],
			},
			"lucide-react": { ChevronDown: () => null, ChevronUp: () => null, X: () => null },
			"../../i18n": { t: (key) => key },
		},
	});
}

test("compileReadOnlySearchPattern escapes literal text, honors caseSensitive, and flags invalid regex", () => {
	const { compileReadOnlySearchPattern } = loadSearchModule();

	const empty = compileReadOnlySearchPattern("", { caseSensitive: false, regex: false });
	assert.equal(empty.pattern, null);
	assert.equal(empty.error, false);

	const literal = compileReadOnlySearchPattern("foo(bar)+", { caseSensitive: false, regex: false });
	assert.equal(literal.error, false);
	assert.ok(literal.pattern.test("x FOO(BAR)+ y"));

	const sensitive = compileReadOnlySearchPattern("Foo", { caseSensitive: true, regex: false });
	assert.equal(sensitive.error, false);
	assert.equal(sensitive.pattern.test("foo"), false);
	sensitive.pattern.lastIndex = 0;
	assert.equal(sensitive.pattern.test("Foo"), true);

	const validRegex = compileReadOnlySearchPattern("max\\w+Ms", { caseSensitive: false, regex: true });
	assert.equal(validRegex.error, false);
	assert.equal(validRegex.pattern.test("maxDelayMs"), true);

	const invalid = compileReadOnlySearchPattern("[unclosed", { caseSensitive: false, regex: true });
	assert.equal(invalid.pattern, null);
	assert.equal(invalid.error, true);
});

test("findTextMatchesInLines reports 1-based line numbers, handles multiple matches per line, zero-length regex, and caps", () => {
	const { compileReadOnlySearchPattern, findTextMatchesInLines } = loadSearchModule();
	const lines = ["const a = foo + foo;", "bar", "FOO"];

	const { pattern } = compileReadOnlySearchPattern("foo", { caseSensitive: false, regex: false });
	const matches = findTextMatchesInLines(lines, pattern);
	assert.equal(matches.length, 3);
	assert.equal(matches[0].lineNumber, 1);
	assert.equal(matches[0].start, 10);
	assert.equal(matches[0].end, 13);
	assert.equal(matches[1].lineNumber, 1);
	assert.equal(matches[1].start, 16);
	assert.equal(matches[2].lineNumber, 3);

	const { pattern: cappedPattern } = compileReadOnlySearchPattern("foo", { caseSensitive: false, regex: false });
	assert.equal(findTextMatchesInLines(lines, cappedPattern, 2).length, 2);

	const { pattern: zeroLen } = compileReadOnlySearchPattern("a*", { caseSensitive: false, regex: true });
	assert.equal(findTextMatchesInLines(["bb"], zeroLen).length, 0);
});
