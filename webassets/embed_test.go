//go:build webassets && !js && !android && !ios

package webassets

import (
	"io/fs"
	"testing"
)

func TestEmbeddedWebClientComplete(t *testing.T) {
	if Files == nil {
		t.Fatal("desktop build has no embedded Web client")
	}
	// NSGo fingerprints asset names. Verify the executable embeds each part
	// needed to load the page, including the compressed WebAssembly client.
	for _, pattern := range []string{"index.html", "*.wasm.br", "*.js", "*.css"} {
		matches, err := fs.Glob(Files, pattern)
		if err != nil || len(matches) == 0 {
			t.Fatalf("embedded Web assets matching %q = %v, %v", pattern, matches, err)
		}
		for _, name := range matches {
			info, err := fs.Stat(Files, name)
			if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
				t.Fatalf("embedded Web asset %s is missing or empty: %v", name, err)
			}
		}
	}
}
