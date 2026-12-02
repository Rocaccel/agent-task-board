package todo

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// writeTodo stores raw bytes as the board file.
func writeTodo(t *testing.T, dir string, data []byte) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, FileNames[0]), data, 0o666); err != nil {
		t.Fatalf("write board: %v", err)
	}
}

// A broken UTF-8 file must read like Node: invalid bytes become U+FFFD, the
// request succeeds, and the rest of the board stays readable.
func TestBrokenUTF8File(t *testing.T) {
	dir := t.TempDir()
	writeTodo(t, dir, []byte("## Backlog\n- caf\xe9 bad\n- ok\n"))

	board, err := ReadBoard(dir)
	if err != nil {
		t.Fatalf("ReadBoard on broken UTF-8: %v", err)
	}
	if len(board.Sections) != 1 || len(board.Sections[0].Tasks) != 2 {
		t.Fatalf("unexpected board shape: %+v", board.Sections)
	}
	first := board.Sections[0].Tasks[0].Text
	if !strings.Contains(first, "caf\uFFFD bad") {
		t.Fatalf("expected replacement character, got %q", first)
	}
	if board.Sections[0].Tasks[1].Text != "ok" {
		t.Fatalf("second task damaged: %q", board.Sections[0].Tasks[1].Text)
	}
}

// A truncated sequence at end of file yields exactly one replacement.
func TestBrokenUTF8TruncatedTail(t *testing.T) {
	dir := t.TempDir()
	writeTodo(t, dir, []byte("## Backlog\n- ab\xe2\x82"))

	board, err := ReadBoard(dir)
	if err != nil {
		t.Fatalf("ReadBoard: %v", err)
	}
	text := board.Sections[0].Tasks[0].Text
	if text != "ab\uFFFD" {
		t.Fatalf("expected one replacement for the truncated tail, got %q", text)
	}
}

// Cyrillic board text must survive a read and a mutation byte for byte.
func TestCyrillicBoardRoundTrip(t *testing.T) {
	dir := t.TempDir()
	writeTodo(t, dir, []byte("# Задачи\n\n## Бэклог\n- Сделать отчёт @high\n"))

	board, err := ReadBoard(dir)
	if err != nil {
		t.Fatalf("ReadBoard: %v", err)
	}
	if got := board.Sections[0].Name; got != "Бэклог" {
		t.Fatalf("section name: %q", got)
	}
	if got := board.Sections[0].Tasks[0].Text; got != "Сделать отчёт @high" {
		t.Fatalf("task text: %q", got)
	}

	_, _, err = Mutate(dir, map[string]any{
		"action":  "add",
		"section": "Бэклог",
		"text":    "Проверить вёрстку",
	})
	if err != nil {
		t.Fatalf("Mutate: %v", err)
	}

	data, err := os.ReadFile(filepath.Join(dir, FileNames[0]))
	if err != nil {
		t.Fatalf("read back: %v", err)
	}
	content := string(data)
	if !strings.Contains(content, "- Проверить вёрстку") {
		t.Fatalf("added task missing:\n%s", content)
	}
	if !strings.Contains(content, "- Сделать отчёт @high") {
		t.Fatalf("original task damaged:\n%s", content)
	}
}

// A missing board file is not an error: ReadTodo reports nil.
func TestReadTodoMissing(t *testing.T) {
	dir := t.TempDir()
	content, err := ReadTodo(dir)
	if err != nil {
		t.Fatalf("ReadTodo: %v", err)
	}
	if content != nil {
		t.Fatalf("expected nil content, got %q", *content)
	}
}
