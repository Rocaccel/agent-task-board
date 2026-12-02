package server

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// projectNames decodes the projects list into plain names.
func projectNames(t *testing.T, payload map[string]any) []string {
	t.Helper()
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var out struct {
		Projects []struct {
			Name     string `json:"name"`
			IsGlobal bool   `json:"isGlobal"`
		} `json:"projects"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	names := make([]string, len(out.Projects))
	for i, p := range out.Projects {
		names[i] = p.Name
	}
	return names
}

// The list shows real directories, hides dotted folders, and puts global first.
func TestListProjectsOrderAndHidden(t *testing.T) {
	base := t.TempDir()
	for _, name := range []string{"global", "zeta", "alpha", "Проект", ".git"} {
		if err := os.MkdirAll(filepath.Join(base, name), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", name, err)
		}
	}
	if err := os.WriteFile(filepath.Join(base, "file.txt"), []byte("x"), 0o666); err != nil {
		t.Fatalf("write file: %v", err)
	}

	payload, err := listProjects(base)
	if err != nil {
		t.Fatalf("listProjects: %v", err)
	}
	got := strings.Join(projectNames(t, payload), ",")
	want := "global,alpha,zeta,Проект"
	if got != want {
		t.Fatalf("projects: got %q, want %q", got, want)
	}
}

// A missing projects directory is an empty list, not an error.
func TestListProjectsMissingDir(t *testing.T) {
	payload, err := listProjects(filepath.Join(t.TempDir(), "no-such"))
	if err != nil {
		t.Fatalf("listProjects: %v", err)
	}
	if names := projectNames(t, payload); len(names) != 0 {
		t.Fatalf("expected no projects, got %v", names)
	}
}

// A Cyrillic project name is accepted and gets a canonical board file.
func TestCreateProjectCyrillic(t *testing.T) {
	base := t.TempDir()
	global := filepath.Join(base, "global")

	rec := httptest.NewRecorder()
	err := createProject(rec, base, global, map[string]any{"name": "Отчёты"})
	if err != nil {
		t.Fatalf("createProject: %v", err)
	}
	if rec.Code != 200 {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	data, err := os.ReadFile(filepath.Join(base, "Отчёты", "TODO.md"))
	if err != nil {
		t.Fatalf("board file: %v", err)
	}
	if !strings.HasPrefix(string(data), "# Tasks") {
		t.Fatalf("unexpected canonical text: %q", string(data))
	}
}

// Names with separators, spaces or dots are refused before touching the disk.
func TestCreateProjectRejectsHostileNames(t *testing.T) {
	base := t.TempDir()
	global := filepath.Join(base, "global")
	for _, name := range []string{"../escape", "a/b", "..", "with space", "a\\b"} {
		rec := httptest.NewRecorder()
		err := createProject(rec, base, global, map[string]any{"name": name})
		if err == nil {
			t.Fatalf("name %q accepted", name)
		}
		he, ok := err.(*httpError)
		if !ok || he.status != 400 {
			t.Fatalf("name %q: expected 400, got %T %v", name, err, err)
		}
	}
}

// A junction inside the projects directory pointing outside must be refused
// for reads. Junctions are Windows-only; other systems use a symlink.
func TestRequireProjectRejectsEscape(t *testing.T) {
	base := t.TempDir()
	global := filepath.Join(base, "global")
	if err := os.MkdirAll(global, 0o755); err != nil {
		t.Fatalf("mkdir global: %v", err)
	}
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "TODO.md"), []byte("# Outside\n"), 0o666); err != nil {
		t.Fatalf("write outside: %v", err)
	}

	link := filepath.Join(base, "escape")
	if runtime.GOOS == "windows" {
		cmd := exec.Command("cmd", "/c", "mklink", "/J", link, outside)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Skipf("cannot create junction: %v (%s)", err, out)
		}
	} else {
		if err := os.Symlink(outside, link); err != nil {
			t.Skipf("cannot create symlink: %v", err)
		}
	}

	if _, err := requireProject(base, global, "escape", false); err == nil {
		t.Fatal("junction outside the projects directory was accepted")
	}

	// It must not be listed either.
	payload, err := listProjects(base)
	if err != nil {
		t.Fatalf("listProjects: %v", err)
	}
	for _, name := range projectNames(t, payload) {
		if name == "escape" {
			t.Fatal("junction is listed as a project")
		}
	}
}
