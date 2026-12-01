//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
)

type mediaIORequest struct {
	path, model, prompt, size string
	count                     int
	image                     []byte
}

// Both HTTP replies and graph commits are observable without relying on disk
// speed. Every request goes to the local fixture, including image edits.
func mediaIOFixture(t *testing.T) (*app, *session, <-chan func(), <-chan mediaIORequest, string) {
	t.Helper()
	a, s, posts := newFileDropFixture(t)
	cx := a.cx
	a.cfg = config{ImageProvider: "fixture", ImageModel: "image-1", VisionProvider: "fixture", VisionModel: "vision-1"}
	a.imageOpen = core.NewSignal(cx, false)
	a.imageProvider = core.NewSignal(cx, "")
	a.imageModel = core.NewSignal(cx, "")
	a.imagePrompt = core.NewSignal(cx, "")
	a.imageSize = core.NewSignal(cx, "")
	a.imageCount = core.NewSignal(cx, 1)
	a.imageRef = core.NewSignal(cx, "")
	a.imageBusy = core.NewSignal(cx, false)
	a.imageErr = core.NewSignal(cx, "")
	a.imageResults = core.NewSignalFunc(cx, []generatedImage(nil), nil)
	a.imageSelected = core.NewSignal(cx, 0)
	a.visionOpen = core.NewSignal(cx, false)
	a.visionProvider = core.NewSignal(cx, "")
	a.visionModel = core.NewSignal(cx, "")
	a.visionPath = core.NewSignal(cx, "")
	a.visionQuestion = core.NewSignal(cx, "")
	a.visionBusy = core.NewSignal(cx, false)
	a.visionErr = core.NewSignal(cx, "")
	a.visionText = core.NewSignal(cx, "")
	requests := make(chan mediaIORequest, 16)
	raw := generatedImageFixtures(t)[0].Data
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		req := mediaIORequest{path: r.URL.Path}
		switch r.URL.Path {
		case "/images/edits":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			defer r.MultipartForm.RemoveAll()
			req.model, req.prompt, req.size = r.FormValue("model"), r.FormValue("prompt"), r.FormValue("size")
			file, _, err := r.FormFile("image")
			if err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			req.image, err = io.ReadAll(file)
			_ = file.Close()
			if err != nil {
				t.Error(err)
			}
		case "/images/generations":
			var body struct {
				Model, Prompt, Size string
				N                   int
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			req.model, req.prompt, req.size, req.count = body.Model, body.Prompt, body.Size, body.N
		case "/chat/completions":
			var body struct {
				Model    string
				Messages []struct {
					Content []struct {
						Text     string
						ImageURL struct{ URL string } `json:"image_url"`
					}
				}
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			req.model = body.Model
			if len(body.Messages) == 1 && len(body.Messages[0].Content) == 2 {
				req.prompt = body.Messages[0].Content[0].Text
				_, data, _ := strings.Cut(body.Messages[0].Content[1].ImageURL.URL, ",")
				req.image, _ = base64.StdEncoding.DecodeString(data)
			}
		default:
			t.Errorf("unexpected paid-provider route: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		requests <- req
		if req.prompt == "fixture failure" {
			http.Error(w, "fixture failure", http.StatusInternalServerError)
			return
		}
		if r.URL.Path == "/chat/completions" {
			_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": "local description"}}}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]string{"b64_json": base64.StdEncoding.EncodeToString(raw)}}})
	}))
	t.Cleanup(srv.Close)
	previousClient, previousLongClient := appHTTPClient, appHTTPLongClient
	client := srv.Client()
	client.Timeout = 5 * time.Second
	appHTTPClient, appHTTPLongClient = client, client
	t.Cleanup(func() { appHTTPClient, appHTTPLongClient = previousClient, previousLongClient })
	cfgDir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", cfgDir)
	writeDropFixture(t, cfgDir, "models.json", []byte(`{"providers":{"fixture":{"baseUrl":`+strconvQuote(srv.URL)+`,"apiKey":"fixture"}}}`))
	photo := writeDropFixture(t, t.TempDir(), "photo.png", raw)
	a.openImageDialog()
	a.imagePrompt.Set("original image prompt")
	a.openVisionDialog()
	a.visionPath.Set(photo)
	a.visionQuestion.Set("original vision question")
	return a, s, posts, requests, photo
}

func nextMediaIOPost(t *testing.T, posts <-chan func()) func() {
	t.Helper()
	select {
	case fn := <-posts:
		return fn
	case <-time.After(5 * time.Second):
		t.Fatal("media worker did not post within five seconds")
		return nil
	}
}

func TestMediaIODiskFailuresPublishOnPost(t *testing.T) {
	for _, kind := range []string{"image", "vision"} {
		for _, failure := range []string{"provider", "missing", "oversize"} {
			t.Run(kind+"/"+failure, func(t *testing.T) {
				a, _, posts, requests, photo := mediaIOFixture(t)
				configDir := os.Getenv("PIDECK_V2_PI_CONFIG")
				var want string
				switch failure {
				case "provider":
					t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
					want = "先选一个供应商"
				case "missing":
					photo += ".missing"
					want = "读不了"
				case "oversize":
					photo = writeDropFixture(t, t.TempDir(), "large.png", make([]byte, (20<<20)+1))
					want = "20 MB"
				}
				a.imageRef.Set(photo)
				a.visionPath.Set(photo)
				run, busy, message := a.generateImageNow, a.imageBusy, a.imageErr
				if kind == "vision" {
					run, busy, message = a.runVision, a.visionBusy, a.visionErr
				}
				run()
				if !busy.GetUntracked() || message.GetUntracked() != "" {
					t.Fatalf("disk failure published on UI: busy=%v error=%q", busy.GetUntracked(), message.GetUntracked())
				}
				complete := nextMediaIOPost(t, posts)
				run() // A completed worker still owns busy until its graph callback.
				fileActionsUIBarrier(t, a, func() func() { return nextMediaIOPost(t, posts) })
				complete()
				if busy.GetUntracked() || !strings.Contains(message.GetUntracked(), want) {
					t.Fatalf("posted failure: busy=%v error=%q; want %q", busy.GetUntracked(), message.GetUntracked(), want)
				}
				select {
				case req := <-requests:
					t.Fatalf("disk failure sent HTTP: %+v", req)
				default:
				}
				t.Setenv("PIDECK_V2_PI_CONFIG", configDir)
				a.imageRef.Set("")
				a.visionPath.Set(writeDropFixture(t, t.TempDir(), "retry.png", generatedImageFixtures(t)[0].Data))
				run()
				nextMediaIOPost(t, posts)()
				if busy.GetUntracked() || message.GetUntracked() != "" {
					t.Fatal("disk failure prevented retry")
				}
			})
		}
	}
}

func TestMediaIORequestSnapshots(t *testing.T) {
	for _, kind := range []string{"generate", "edit", "vision"} {
		t.Run(kind, func(t *testing.T) {
			a, s, posts, requests, photo := mediaIOFixture(t)
			c := a.cfg
			c.SessionSort = "name"
			a.st = &store{path: filepath.Join(t.TempDir(), "config.json"), c: &c}
			defer configWrites.Wait()
			a.imageSize.Set("1536x1024")
			a.imageCount.Set(2)
			if kind == "edit" {
				a.imageRef.Set(photo)
			}
			if kind == "vision" {
				a.runVision()
			} else {
				a.generateImageNow()
			}
			// Edit the next draft immediately. Workers may only use the submitted input.
			a.imageProvider.Set("new provider")
			a.imagePrompt.Set("next image draft")
			a.imageModel.Set("next image model")
			a.imageRef.Set(photo + ".new")
			a.imageSize.Set("1024x1024")
			a.imageCount.Set(4)
			s.draft.Set("new composer draft")
			if kind != "vision" {
				a.visionModel.Set("next vision model")
			}
			complete := nextMediaIOPost(t, posts)
			var req mediaIORequest
			select {
			case req = <-requests:
			default:
				t.Fatalf("no local request; image error=%q vision error=%q", a.imageErr.GetUntracked(), a.visionErr.GetUntracked())
			}
			wantModel, wantPrompt := "image-1", "original image prompt"
			if kind == "vision" {
				wantModel, wantPrompt = "vision-1", "original vision question"
			}
			if req.model != wantModel || req.prompt != wantPrompt {
				t.Fatalf("request used edited input: %+v", req)
			}
			if kind == "generate" && (req.path != "/images/generations" || req.size != "1536x1024" || req.count != 2) {
				t.Fatalf("generation used wrong endpoint, size or count: %+v", req)
			}
			if kind != "generate" && !bytes.Equal(req.image, generatedImageFixtures(t)[0].Data) {
				t.Fatal("worker did not read the captured image path")
			}
			if len(a.imageResults.GetUntracked()) != 0 || a.visionText.GetUntracked() != "" {
				t.Fatal("worker published success before Post")
			}
			fileActionsUIBarrier(t, a, func() func() { return nextMediaIOPost(t, posts) })
			complete()
			configWrites.Wait()
			saved, err := os.ReadFile(a.st.path)
			var persisted config
			if err != nil || json.Unmarshal(saved, &persisted) != nil || persisted.SessionSort != "name" {
				t.Fatalf("async config save lost unrelated settings: error=%v", err)
			}
			if kind == "vision" {
				if a.visionText.GetUntracked() != "local description" || persisted.VisionProvider != "fixture" || persisted.VisionModel != "vision-1" {
					t.Fatal("vision success or its submitted preferences were not published")
				}
			} else if len(a.imageResults.GetUntracked()) != 1 || persisted.ImageProvider != "fixture" || persisted.ImageModel != "image-1" || persisted.ImageSize != "1536x1024" || persisted.ImageCount != 2 {
				t.Fatal("image success or its submitted preferences were not published")
			}
			if a.imagePrompt.GetUntracked() != "next image draft" || a.imageModel.GetUntracked() != "next image model" || a.imageProvider.GetUntracked() != "new provider" || s.draft.GetUntracked() != "new composer draft" {
				t.Fatal("completion overwrote the user's next draft")
			}
		})
	}
}

func TestMediaIOImageDialogOwnership(t *testing.T) {
	for _, mode := range []string{"close", "reopen", "reopen-http-error", "reopen-disk-error"} {
		t.Run(mode, func(t *testing.T) {
			a, _, posts, _, photo := mediaIOFixture(t)
			if mode == "reopen-http-error" {
				a.imagePrompt.Set("fixture failure")
			}
			if mode == "reopen-disk-error" {
				a.imageRef.Set(photo + ".missing")
			}
			a.generateImageNow()
			old := nextMediaIOPost(t, posts)
			a.imageOpen.Set(false)
			if mode != "close" {
				a.openImageDialog()
				a.imagePrompt.Set("new request")
				a.generateImageNow()
			}
			old()
			if len(a.imageResults.GetUntracked()) != 0 || a.imageErr.GetUntracked() != "" {
				t.Fatal("old image callback published into a closed or replaced dialog")
			}
			if mode != "close" {
				if !a.imageBusy.GetUntracked() {
					t.Fatal("old image callback released the new request's busy state")
				}
				nextMediaIOPost(t, posts)()
				if a.imageBusy.GetUntracked() || len(a.imageResults.GetUntracked()) != 1 {
					t.Fatal("new image request did not publish")
				}
			}
		})
	}
}

func TestMediaIOVisionDiskFailureOwnership(t *testing.T) {
	for _, failure := range []string{"provider", "path"} {
		for _, mode := range []string{"edited", "closed", "reopened"} {
			t.Run(failure+"/"+mode, func(t *testing.T) {
				a, _, posts, _, photo := mediaIOFixture(t)
				configDir := os.Getenv("PIDECK_V2_PI_CONFIG")
				if failure == "provider" {
					t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
				} else {
					a.visionPath.Set(photo + ".missing")
				}
				a.runVision()
				old := nextMediaIOPost(t, posts)
				t.Setenv("PIDECK_V2_PI_CONFIG", configDir)
				switch mode {
				case "edited":
					a.visionQuestion.Set("keep this new question")
				case "closed":
					a.visionOpen.Set(false)
				case "reopened":
					a.visionOpen.Set(false)
					a.openVisionDialog()
					a.visionPath.Set(photo)
					a.runVision()
				}
				old()
				if a.visionErr.GetUntracked() != "" || a.visionText.GetUntracked() != "" {
					t.Fatal("obsolete disk failure published into the current vision input")
				}
				if mode == "edited" && a.visionBusy.GetUntracked() {
					t.Fatal("discarding the old input's disk error left it busy")
				}
				if mode == "reopened" {
					if !a.visionBusy.GetUntracked() {
						t.Fatal("old disk error released the new vision request's busy state")
					}
					nextMediaIOPost(t, posts)()
					if a.visionBusy.GetUntracked() || a.visionText.GetUntracked() != "local description" {
						t.Fatal("new vision request did not publish")
					}
				}
			})
		}
	}
}

func TestMediaIOSaveSnapshotAndOwnership(t *testing.T) {
	for _, mode := range []string{"success", "new-selection", "failure", "reopen"} {
		t.Run(mode, func(t *testing.T) {
			a, s, posts, _, _ := mediaIOFixture(t)
			images := generatedImageFixtures(t)
			a.imageResults.Set(images)
			a.imageSelected.Set(1)
			project := s.WS
			if mode == "failure" {
				s.WS = writeDropFixture(t, project, "not-a-directory", []byte("keep"))
			}
			a.saveGeneratedImage()
			if !a.imageBusy.GetUntracked() || !a.imageOpen.GetUntracked() || len(a.diagSnapshot()) != 0 {
				t.Fatal("save did not reserve busy before asynchronous disk I/O")
			}
			complete := nextMediaIOPost(t, posts)
			a.saveGeneratedImage()
			fileActionsUIBarrier(t, a, func() func() { return nextMediaIOPost(t, posts) })
			s.WS = t.TempDir()
			if mode == "new-selection" {
				a.imageSelected.Set(0)
			}
			s.draft.Set("keep new draft")
			if mode == "reopen" {
				a.imageOpen.Set(false)
				a.openImageDialog()
				a.imagePrompt.Set("new dialog draft")
				a.generateImageNow()
			}
			complete()
			if s.draft.GetUntracked() != "keep new draft" {
				t.Fatal("save lost the new composer draft")
			}
			if mode == "reopen" {
				if !a.imageOpen.GetUntracked() || !a.imageBusy.GetUntracked() || a.imagePrompt.GetUntracked() != "new dialog draft" || len(a.diagSnapshot()) != 0 {
					t.Fatal("old save completion changed the new dialog")
				}
				nextMediaIOPost(t, posts)()
			} else {
				wantOpen := mode == "failure" || mode == "new-selection"
				if a.imageBusy.GetUntracked() || a.imageOpen.GetUntracked() != wantOpen || len(a.diagSnapshot()) != 1 {
					t.Fatal("save completion did not release busy and publish the expected dialog/toast state")
				}
			}
			if mode != "failure" {
				files, err := os.ReadDir(project)
				if err != nil || len(files) != 1 || filepath.Ext(files[0].Name()) != ".jpg" {
					t.Fatalf("save did not use the submitted project/MIME: files=%v error=%v", files, err)
				}
				raw, err := os.ReadFile(filepath.Join(project, files[0].Name()))
				if err != nil || !bytes.Equal(raw, images[1].Data) {
					t.Fatal("save did not use the selected image bytes")
				}
			} else {
				// Showing the first toast posts its timer's startup separately.
				nextMediaIOPost(t, posts)()
				a.saveGeneratedImage() // Retry in the valid project selected while saving.
				nextMediaIOPost(t, posts)()
				if a.imageBusy.GetUntracked() || a.imageOpen.GetUntracked() {
					t.Fatal("failed save could not retry")
				}
			}
			if mode != "failure" {
				files, err := os.ReadDir(s.WS)
				if err != nil || len(files) != 0 {
					t.Fatal("save followed a later project selection")
				}
			}
		})
	}
}

// Runtime queues prove publication and ownership. This narrowly scoped source
// guard additionally proves that disk reads/writes themselves run in workers,
// and that workers never obtain their inputs from graph or app config state.
func TestMediaIOWorkerBoundaries(t *testing.T) {
	for _, target := range []struct{ file, method string }{{"ui_image.go", "generateImageNow"}, {"ui_image.go", "saveGeneratedImage"}, {"ui_vision.go", "runVision"}} {
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, target.file, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		var inspect func(ast.Node, bool)
		inspect = func(root ast.Node, worker bool) {
			ast.Inspect(root, func(node ast.Node) bool {
				switch n := node.(type) {
				case *ast.GoStmt:
					inspect(n.Call, true)
					return false
				case *ast.CallExpr:
					name := ""
					switch fn := n.Fun.(type) {
					case *ast.Ident:
						name = fn.Name
					case *ast.SelectorExpr:
						name = fn.Sel.Name
					}
					if name == "Post" {
						for _, arg := range n.Args {
							inspect(arg, false)
						}
						return false
					}
					if name == "runFileOperation" && len(n.Args) == 3 {
						inspect(n.Args[0], false)
						inspect(n.Args[1], true)
						inspect(n.Args[2], false)
						return false
					}
					if name == "edit" || (!worker && (name == "ReadFile" || name == "readProviderConfigs" || name == "requestImages" || name == "describeVisionImage" || name == "writeFileAtomic")) {
						t.Errorf("%s: %s performs disk I/O on the UI path", fset.Position(n.Pos()), target.method)
					}
				case *ast.SelectorExpr:
					if id, ok := n.X.(*ast.Ident); worker && ok && id.Name == "a" && n.Sel.Name != "cx" {
						t.Errorf("%s: worker reads app/graph state a.%s", fset.Position(n.Pos()), n.Sel.Name)
					}
				}
				return true
			})
		}
		for _, decl := range file.Decls {
			if fn, ok := decl.(*ast.FuncDecl); ok && fn.Name.Name == target.method {
				inspect(fn.Body, false)
			}
		}
	}
}
