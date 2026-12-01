//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func generatedImageFixtures(t *testing.T) []generatedImage {
	var pngBytes, jpegBytes bytes.Buffer
	pixel := image.NewRGBA(image.Rect(0, 0, 1, 1))
	if err := png.Encode(&pngBytes, pixel); err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(&jpegBytes, pixel, nil); err != nil {
		t.Fatal(err)
	}
	return []generatedImage{
		{Data: pngBytes.Bytes(), Mime: "image/png"},
		{Data: jpegBytes.Bytes(), Mime: "image/jpeg"},
	}
}

func TestGeneratedImageResultTypes(t *testing.T) {
	fixtures := generatedImageFixtures(t)
	pngImage, jpegImage := fixtures[0], fixtures[1]
	for _, tc := range []struct {
		name    string
		batches [][]generatedImage
	}{
		{"png-then-jpeg", [][]generatedImage{{pngImage}, {jpegImage}}},
		{"jpeg-then-png", [][]generatedImage{{jpegImage}, {pngImage}}},
		{"mixed-png-first", [][]generatedImage{{pngImage, jpegImage}}},
		{"mixed-jpeg-first", [][]generatedImage{{jpegImage, pngImage}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, s, posts := newFileDropFixture(t)
			cx := a.cx
			a.imageOpen = core.NewSignal(cx, true)
			a.imageProvider = core.NewSignal(cx, "fixture")
			a.imageModel = core.NewSignal(cx, "local-fixture")
			a.imagePrompt = core.NewSignal(cx, "fixture")
			a.imageSize = core.NewSignal(cx, "1024x1024")
			a.imageCount = core.NewSignal(cx, 1)
			a.imageRef = core.NewSignal(cx, "")
			a.imageBusy = core.NewSignal(cx, false)
			a.imageErr = core.NewSignal(cx, "")
			a.imageResults = core.NewSignalFunc(cx, []generatedImage(nil), nil)
			a.imageSelected = core.NewSignal(cx, 0)
			batch := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				items := make([]map[string]string, 0, len(tc.batches[batch]))
				for _, img := range tc.batches[batch] {
					items = append(items, map[string]string{"b64_json": base64.StdEncoding.EncodeToString(img.Data)})
				}
				batch++
				_ = json.NewEncoder(w).Encode(map[string]any{"data": items})
			}))
			defer srv.Close()
			cfgDir := t.TempDir()
			models := `{"providers":{"fixture":{"api":"openai-completions","baseUrl":` + strconvQuote(srv.URL) + `,"apiKey":"fixture","models":[{"id":"local-fixture"}]}}}`
			if err := writeFileAtomic(filepath.Join(cfgDir, "models.json"), []byte(models), 0o600); err != nil {
				t.Fatal(err)
			}
			t.Setenv("PIDECK_V2_PI_CONFIG", cfgDir)
			var want []generatedImage
			for _, images := range tc.batches {
				a.generateImageNow()
				applyFileDrop(t, posts)
				want = append(want, images...)
				if err := a.imageErr.GetUntracked(); err != "" {
					t.Fatal(err)
				}
				if got := a.imageSelected.GetUntracked(); got != len(want)-1 {
					t.Fatalf("selected index = %d; want %d", got, len(want)-1)
				}
			}
			if got := len(a.imageResults.GetUntracked()); got != len(want) {
				t.Fatalf("results = %d; want %d", got, len(want))
			}
			for _, idx := range []int{len(want) - 1, 0, len(want) - 1} {
				a.imageSelected.Set(idx)
				img := want[idx]
				if got := a.selectedImage(); got.Mime != img.Mime || !bytes.Equal(got.Data, img.Data) {
					t.Fatalf("selected image %d MIME=%q bytes match=%v; want %q", idx, got.Mime, bytes.Equal(got.Data, img.Data), img.Mime)
				}
				t.Run("insert", func(t *testing.T) {
					a.insertGeneratedImage()
					images := s.images.GetUntracked()
					if len(images) == 0 {
						t.Fatal("selected result was not attached")
					}
					got := images[len(images)-1]
					if got.MimeType != img.Mime || got.Name != "generated"+imageExt(img.Mime) || !bytes.Equal(got.Data, img.Data) {
						t.Fatalf("attachment MIME=%q name=%q bytes match=%v; want MIME=%q name=%q", got.MimeType, got.Name, bytes.Equal(got.Data, img.Data), img.Mime, "generated"+imageExt(img.Mime))
					}
				})
				t.Run("save", func(t *testing.T) {
					s.WS = t.TempDir()
					a.saveGeneratedImage()
					// The write runs on a worker; toasts post their own callbacks, so
					// run posts until the file reservation is released.
					deadline := time.After(5 * time.Second)
					for len(a.fileOpsBusy) > 0 {
						select {
						case fn := <-posts:
							fn()
						case <-deadline:
							t.Fatal("image save did not publish within 5 seconds")
						}
					}
					files, err := os.ReadDir(s.WS)
					if err != nil || len(files) != 1 {
						t.Fatalf("saved files=%v error=%v; want one image and no temporary files", files, err)
					}
					raw, err := os.ReadFile(filepath.Join(s.WS, files[0].Name()))
					if err != nil || filepath.Ext(files[0].Name()) != imageExt(img.Mime) || !bytes.Equal(raw, img.Data) {
						t.Fatalf("saved extension=%q bytes match=%v error=%v; want %q", filepath.Ext(files[0].Name()), bytes.Equal(raw, img.Data), err, imageExt(img.Mime))
					}
				})
			}
			for _, idx := range []int{-1, len(want), len(want) + 1} {
				a.imageSelected.Set(idx)
				if got := a.selectedImage(); len(got.Data) != 0 || got.Mime != "" {
					t.Fatalf("invalid index %d returned a nonempty image", idx)
				}
				s.WS = t.TempDir()
				before := len(s.images.GetUntracked())
				a.insertGeneratedImage()
				a.saveGeneratedImage()
				files, err := os.ReadDir(s.WS)
				if err != nil || len(files) != 0 || len(s.images.GetUntracked()) != before {
					t.Fatalf("invalid index %d changed attachments or saved files: %v", idx, err)
				}
			}
		})
	}
}

func TestGeneratedImagePreviewSelection(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("driven headless; a platform run is for pixels")
	}
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	images := generatedImageFixtures(t)
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = &app{
			cx:            cx,
			imageOpen:     core.NewSignal(cx, true),
			imageProvider: core.NewSignal(cx, ""),
			imageModel:    core.NewSignal(cx, "fixture"),
			imagePrompt:   core.NewSignal(cx, "fixture"),
			imageSize:     core.NewSignal(cx, "1024x1024"),
			imageCount:    core.NewSignal(cx, 1),
			imageRef:      core.NewSignal(cx, ""),
			imageBusy:     core.NewSignal(cx, false),
			imageErr:      core.NewSignal(cx, ""),
			imageResults:  core.NewSignalFunc(cx, images, nil),
			imageSelected: core.NewSignal(cx, 1),
		}
		return a.imageDialog()
	}, nsgotest.Size(1280, 1600))
	for _, idx := range []int{1, 0, 1, -1, len(images)} {
		if idx >= 0 && idx < len(images) {
			screen.Press("id:image-thumb-" + fmt.Sprint(idx))
		} else {
			screen.Post(func() { a.imageSelected.Set(idx) })
			screen.Settle()
		}
		want := idx
		if want < 0 || want >= len(images) {
			want = len(images) - 1
		}
		preview := screen.Find("label:生成的图片")
		if !bytes.Equal(preview.Image.Source.Data, images[want].Data) {
			t.Fatalf("preview at index %d does not match image %d", idx, want)
		}
	}
}
