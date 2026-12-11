package todo

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

const canon = "# Tasks\n\n## Backlog\n- Alpha @high\n- Beta\n\n## done\n- Gamma @low\n"

func mustParse(t *testing.T, md string) *Doc {
	t.Helper()
	return Parse(md)
}

func names(doc *Doc) []string {
	out := make([]string, len(doc.Sections))
	for i, s := range doc.Sections {
		out[i] = s.Name
	}
	return out
}

func actionErr(t *testing.T, doc *Doc, body map[string]any, status int, part string) {
	t.Helper()
	err := ApplyAction(doc, body)
	if err == nil {
		t.Fatalf("expected error containing %q, nothing thrown", part)
	}
	he, ok := err.(*HTTPError)
	if !ok {
		t.Fatalf("expected HTTPError, got %T: %v", err, err)
	}
	if he.Status != status {
		t.Fatalf("expected status %d, got %d (%s)", status, he.Status, he.Message)
	}
	if part != "" && !strings.Contains(he.Message, part) {
		t.Fatalf("message without %q: %s", part, he.Message)
	}
}

func TestParseTodoSplitsPreambleAndSections(t *testing.T) {
	doc := mustParse(t, canon)
	if doc.EOL != "\n" {
		t.Fatalf("eol = %q", doc.EOL)
	}
	if !reflect.DeepEqual(doc.Preamble, []string{"# Tasks", ""}) {
		t.Fatalf("preamble = %#v", doc.Preamble)
	}
	if !reflect.DeepEqual(names(doc), []string{"Backlog", "done"}) {
		t.Fatalf("sections = %#v", names(doc))
	}
	if !reflect.DeepEqual(doc.Sections[0].Lines, []string{"- Alpha @high", "- Beta", ""}) {
		t.Fatalf("lines = %#v", doc.Sections[0].Lines)
	}
}

func TestParseFoldsRepeatedHeading(t *testing.T) {
	doc := mustParse(t, "# T\n\n## Backlog\n- a\n\n## backlog\n- b\n")
	if len(doc.Sections) != 1 {
		t.Fatalf("sections = %d", len(doc.Sections))
	}
	var tasks []string
	for _, line := range doc.Sections[0].Lines {
		if strings.HasPrefix(line, "- ") {
			tasks = append(tasks, line)
		}
	}
	if !reflect.DeepEqual(tasks, []string{"- a", "- b"}) {
		t.Fatalf("tasks = %#v", tasks)
	}
}

func TestParseKeepsCRLF(t *testing.T) {
	doc := mustParse(t, "# T\r\n\r\n## Backlog\r\n- a\r\n")
	if doc.EOL != "\r\n" {
		t.Fatalf("eol = %q", doc.EOL)
	}
	if !reflect.DeepEqual(doc.Sections[0].Lines, []string{"- a", ""}) {
		t.Fatalf("lines = %#v", doc.Sections[0].Lines)
	}
}

func TestFindSectionCaseInsensitive(t *testing.T) {
	doc := mustParse(t, canon)
	if s := FindSection(doc, "done"); s == nil || s.Name != "done" {
		t.Fatalf("done lookup = %#v", s)
	}
	if s := FindSection(doc, "DONE"); s == nil || s.Name != "done" {
		t.Fatalf("DONE lookup = %#v", s)
	}
	if s := FindSection(doc, "  backlog  "); s == nil || s.Name != "Backlog" {
		t.Fatalf("backlog lookup = %#v", s)
	}
	if s := FindSection(doc, "missing"); s != nil {
		t.Fatalf("missing lookup = %#v", s)
	}
}

func TestTasksOfAndTaskText(t *testing.T) {
	doc := mustParse(t, "# T\n\n## S\n- plain\n- [x] checked\n")
	tasks := TasksOf(doc.Sections[0])
	if len(tasks) != 2 {
		t.Fatalf("tasks = %d", len(tasks))
	}
	if got := TaskText(doc.Sections[0].Lines[tasks[0]]); got != "plain" {
		t.Fatalf("text[0] = %q", got)
	}
	if got := TaskText(doc.Sections[0].Lines[tasks[1]]); got != "checked" {
		t.Fatalf("text[1] = %q", got)
	}
}

func TestPlainTaskDropsCheckbox(t *testing.T) {
	cases := map[string]string{
		"- [ ] keep me":       "- keep me",
		"- [x] done thing   ": "- done thing",
		"- already plain":     "- already plain",
	}
	for in, want := range cases {
		if got := PlainTask(in); got != want {
			t.Fatalf("PlainTask(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestExtractTags(t *testing.T) {
	if got := ExtractTags("do it @a @b:1"); !reflect.DeepEqual(got, []string{"@a", "@b:1"}) {
		t.Fatalf("tags = %#v", got)
	}
	if got := ExtractTags("no tags here"); !reflect.DeepEqual(got, []string{}) {
		t.Fatalf("tags = %#v", got)
	}
}

func TestPrioRank(t *testing.T) {
	cases := []struct {
		text string
		want int
	}{
		{"x @high", 0},
		{"x @MID", 1},
		{"x @medium", 1},
		{"x @low", 2},
		{"no tag", 3},
		{"x @higher", 3},
		{"x @mid.", 3},
	}
	for _, c := range cases {
		if got := PrioRank(c.text); got != c.want {
			t.Fatalf("PrioRank(%q) = %d, want %d", c.text, got, c.want)
		}
	}
}

func TestCyclePrio(t *testing.T) {
	cases := []struct{ in, want string }{
		{"Alpha", "Alpha @low"},
		{"Alpha @low", "Alpha @mid"},
		{"Alpha @mid", "Alpha @high"},
		{"Alpha @high", "Alpha"},
		{"@high", ""},
		{"Alpha @medium", "Alpha @high"},
		{"a  b", "a  b @low"},
		{"a  @low  b", "a b @mid"},
	}
	for _, c := range cases {
		if got := CyclePrio(c.in); got != c.want {
			t.Fatalf("CyclePrio(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestSortSectionByPriority(t *testing.T) {
	sec := &Section{Lines: []string{
		"- none1", "- l1 @low", "- h1 @high", "- m1 @mid", "- l2 @low", "note",
	}}
	SortSectionByPriority(sec)
	want := []string{"- h1 @high", "- m1 @mid", "- l1 @low", "- l2 @low", "- none1", "note"}
	if !reflect.DeepEqual(sec.Lines, want) {
		t.Fatalf("lines = %#v", sec.Lines)
	}
}

func TestAddSectionAppendsWithBlankLine(t *testing.T) {
	doc := mustParse(t, canon)
	sec := AddSection(doc, "Fresh")
	if !reflect.DeepEqual(sec.Lines, []string{""}) {
		t.Fatalf("lines = %#v", sec.Lines)
	}
	if len(doc.Sections) != 3 {
		t.Fatalf("sections = %d", len(doc.Sections))
	}
}

func TestSerializeRoundTrip(t *testing.T) {
	if got := Serialize(Parse(canon)); got != canon {
		t.Fatalf("serialize = %q, want %q", got, canon)
	}
}

func TestRevOf(t *testing.T) {
	empty := RevOf(nil)
	body := "body"
	if RevOf(&body) == empty {
		t.Fatal("distinct content, same rev")
	}
	if len(empty) != 40 {
		t.Fatalf("rev length = %d", len(empty))
	}
}

func TestBuildBoard(t *testing.T) {
	content := canon
	b := BuildBoard("C:/p", &content)
	if !b.Exists {
		t.Fatal("exists = false")
	}
	if !reflect.DeepEqual(sectionNames(b), []string{"Backlog", "done"}) {
		t.Fatalf("sections = %#v", sectionNames(b))
	}
	want := []BoardTask{
		{Index: 0, Text: "Alpha @high", Done: false, Tags: []string{"@high"}},
		{Index: 1, Text: "Beta", Done: false, Tags: []string{}},
	}
	if !reflect.DeepEqual(b.Sections[0].Tasks, want) {
		t.Fatalf("tasks = %#v", b.Sections[0].Tasks)
	}
	if !b.Sections[1].Tasks[0].Done {
		t.Fatal("done task not marked done")
	}
}

func TestBuildBoardMissingFile(t *testing.T) {
	b := BuildBoard("C:/p", nil)
	if b.Exists {
		t.Fatal("exists = true")
	}
	if len(b.Sections) != 0 {
		t.Fatalf("sections = %#v", b.Sections)
	}
}

func TestAddAction(t *testing.T) {
	doc := mustParse(t, canon)
	if err := ApplyAction(doc, map[string]any{"action": "add", "section": "Backlog", "text": "New one"}); err != nil {
		t.Fatal(err)
	}
	if doc.Sections[0].Lines[0] != "- New one" {
		t.Fatalf("lines = %#v", doc.Sections[0].Lines)
	}
	if err := ApplyAction(doc, map[string]any{"action": "add", "section": "Fresh", "text": "Brand new"}); err != nil {
		t.Fatal(err)
	}
	if doc.Sections[2].Name != "Fresh" || doc.Sections[2].Lines[0] != "- Brand new" {
		t.Fatalf("fresh = %#v", doc.Sections[2])
	}
	if err := ApplyAction(doc, map[string]any{"action": "add", "section": "DONE", "text": "To done"}); err != nil {
		t.Fatal(err)
	}
	if doc.Sections[1].Lines[0] != "- To done" {
		t.Fatalf("done lines = %#v", doc.Sections[1].Lines)
	}
}

func TestAddRejectsBadInput(t *testing.T) {
	doc := mustParse(t, canon)
	actionErr(t, doc, map[string]any{"action": "add", "section": "X\n## Injected", "text": "t"}, 400, "single line")
	actionErr(t, doc, map[string]any{"action": "add", "section": "", "text": "t"}, 400, "required")
	actionErr(t, doc, map[string]any{"action": "add", "section": "Backlog", "text": "  "}, 400, "text required")
}

func TestEditDropsCheckbox(t *testing.T) {
	doc := mustParse(t, "# T\n\n## S\n- [x] old\n- keep\n")
	if err := ApplyAction(doc, map[string]any{"action": "edit", "section": "S", "index": 0, "text": "new"}); err != nil {
		t.Fatal(err)
	}
	if doc.Sections[0].Lines[0] != "- new" {
		t.Fatalf("line = %q", doc.Sections[0].Lines[0])
	}
	actionErr(t, doc, map[string]any{"action": "edit", "section": "S", "index": 0, "text": "a\nb"}, 400, "single line")
	actionErr(t, doc, map[string]any{"action": "edit", "section": "S", "index": 9, "text": "x"}, 400, "task not found")
}

func TestEditStripsSysTags(t *testing.T) {
	doc := mustParse(t, "# T\n\n## S\n- task @created:2020-01-01T00:00:00.000Z @edited:2020-02-02T00:00:00.000Z\n")
	if err := ApplyAction(doc, map[string]any{"action": "edit", "section": "S", "index": 0, "text": "task"}); err != nil {
		t.Fatal(err)
	}
	if doc.Sections[0].Lines[0] != "- task" {
		t.Fatalf("line = %q", doc.Sections[0].Lines[0])
	}
}

func TestDelete(t *testing.T) {
	doc := mustParse(t, canon)
	if err := ApplyAction(doc, map[string]any{"action": "delete", "section": "Backlog", "index": 1}); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(doc.Sections[0].Lines, []string{"- Alpha @high", ""}) {
		t.Fatalf("lines = %#v", doc.Sections[0].Lines)
	}
	actionErr(t, doc, map[string]any{"action": "delete", "section": "Backlog", "index": 5}, 400, "task not found")
	actionErr(t, doc, map[string]any{"action": "delete", "section": "Nope", "index": 0}, 400, "section not found")
}

func TestMoveCreatesTargetSection(t *testing.T) {
	doc := mustParse(t, "# Tasks\n\n## Backlog\n- One\n- Two\n")
	err := ApplyAction(doc, map[string]any{
		"action": "move",
		"from":   map[string]any{"section": "Backlog", "index": 1},
		"to":     map[string]any{"section": "Review", "index": 0},
	})
	if err != nil {
		t.Fatal(err)
	}
	review := FindSection(doc, "Review")
	if review == nil {
		t.Fatal("Review section not created")
	}
	if got := TaskText(review.Lines[0]); got != "Two" {
		t.Fatalf("moved task = %q", got)
	}
}

func TestPriority(t *testing.T) {
	doc := mustParse(t, canon)
	if err := ApplyAction(doc, map[string]any{"action": "priority", "section": "Backlog", "index": 1}); err != nil {
		t.Fatal(err)
	}
	if doc.Sections[0].Lines[1] != "- Beta @low" {
		t.Fatalf("line = %q", doc.Sections[0].Lines[1])
	}
	if err := ApplyAction(doc, map[string]any{"action": "priority", "section": "Backlog", "index": 0}); err != nil {
		t.Fatal(err)
	}
	if doc.Sections[0].Lines[0] != "- Alpha" {
		t.Fatalf("line = %q", doc.Sections[0].Lines[0])
	}
}

func TestSortAction(t *testing.T) {
	doc := mustParse(t, "# T\n\n## S\n- plain\n- x @high\n")
	if err := ApplyAction(doc, map[string]any{"action": "sort", "section": "S"}); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(doc.Sections[0].Lines, []string{"- x @high", "- plain", ""}) {
		t.Fatalf("lines = %#v", doc.Sections[0].Lines)
	}
}

func TestClear(t *testing.T) {
	doc := mustParse(t, "# T\n\n## S\n- a\nnote\n- b\n")
	if err := ApplyAction(doc, map[string]any{"action": "clear", "section": "S"}); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(doc.Sections[0].Lines, []string{"note", ""}) {
		t.Fatalf("lines = %#v", doc.Sections[0].Lines)
	}
}

func TestClearKeepsLoop(t *testing.T) {
	doc := mustParse(t, "# T\n\n## Done\n- one\n- daily report @loop\n- two @LOOP\n- three @looped\n")
	if err := ApplyAction(doc, map[string]any{"action": "clear", "section": "Done"}); err != nil {
		t.Fatal(err)
	}
	want := []string{"- daily report @loop", "- two @LOOP", ""}
	if !reflect.DeepEqual(doc.Sections[0].Lines, want) {
		t.Fatalf("lines = %#v", doc.Sections[0].Lines)
	}
}

func TestUnknownAction(t *testing.T) {
	doc := mustParse(t, canon)
	actionErr(t, doc, map[string]any{"action": "nope"}, 400, "unknown action")
}

func TestWriteAtomic(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "TODO.md")
	if err := WriteAtomic(file, canon); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != canon {
		t.Fatalf("content = %q", data)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "TODO.md" {
		t.Fatalf("dir = %#v", entries)
	}
}

func TestMutate(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "TODO.md"), []byte(canon), 0o644); err != nil {
		t.Fatal(err)
	}
	text, board, err := Mutate(dir, map[string]any{"action": "add", "section": "Backlog", "text": "New one"})
	if err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(filepath.Join(dir, "TODO.md"))
	if string(data) != text {
		t.Fatalf("written = %q, returned = %q", data, text)
	}
	if !board.Exists {
		t.Fatal("exists = false")
	}
	found := false
	for _, task := range board.Sections[0].Tasks {
		if strings.HasPrefix(task.Text, "New one") {
			found = true
		}
	}
	if !found {
		t.Fatalf("board = %#v", board.Sections[0].Tasks)
	}
}

func TestMutateWithOpenReader(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "TODO.md")
	if err := os.WriteFile(file, []byte(canon), 0o644); err != nil {
		t.Fatal(err)
	}
	open, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	type result struct {
		text string
		err  error
	}
	started := make(chan struct{})
	done := make(chan result, 1)
	go func() {
		close(started)
		text, _, err := Mutate(dir, map[string]any{"action": "add", "section": "Backlog", "text": "While read"})
		done <- result{text, err}
	}()
	<-started
	time.Sleep(50 * time.Millisecond)
	open.Close()
	var got result
	select {
	case got = <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Mutate did not finish")
	}
	if got.err != nil {
		t.Fatal(got.err)
	}
	if !strings.Contains(got.text, "While read") {
		t.Fatalf("text = %q", got.text)
	}
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "While read") {
		t.Fatalf("file = %q", data)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "TODO.md" {
		t.Fatalf("dir = %#v", entries)
	}
}

func TestMutateCreatesCanonicalBoard(t *testing.T) {
	dir := t.TempDir()
	_, board, err := Mutate(dir, map[string]any{"action": "add", "section": "Backlog", "text": "First"})
	if err != nil {
		t.Fatal(err)
	}
	if !board.Exists {
		t.Fatal("exists = false")
	}
	if !reflect.DeepEqual(sectionNames(board), CanonicalSections) {
		t.Fatalf("sections = %#v", sectionNames(board))
	}
}

func TestMutateStaleRev(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "TODO.md")
	if err := os.WriteFile(file, []byte(canon), 0o644); err != nil {
		t.Fatal(err)
	}
	_, _, err := Mutate(dir, map[string]any{"rev": "stale-rev", "action": "add", "section": "Backlog", "text": "x"})
	he, ok := err.(*HTTPError)
	if !ok || he.Status != 409 || he.Message != "stale board" {
		t.Fatalf("err = %#v", err)
	}
	data, _ := os.ReadFile(file)
	if string(data) != canon {
		t.Fatalf("file changed: %q", data)
	}
}

func TestRequireSectionName(t *testing.T) {
	if got, err := RequireSectionName("Fine", "section"); err != nil || got != "Fine" {
		t.Fatalf("got %q, %v", got, err)
	}
	if _, err := RequireSectionName("X\n## Y", "section"); err == nil || !strings.Contains(err.Error(), "single line") {
		t.Fatalf("err = %v", err)
	}
	if _, err := RequireSectionName(nil, "section"); err == nil || !strings.Contains(err.Error(), "required") {
		t.Fatalf("err = %v", err)
	}
}

func TestRequireInt(t *testing.T) {
	if n, err := requireInt(2, "index"); err != nil || n != 2 {
		t.Fatalf("n = %v, err = %v", n, err)
	}
	if n, err := requireInt(0, "index"); err != nil || n != 0 {
		t.Fatalf("n = %v, err = %v", n, err)
	}
	for _, bad := range []any{"x", -1, 1.5} {
		if _, err := requireInt(bad, "index"); err == nil || !strings.Contains(err.Error(), "index must be") {
			t.Fatalf("%v: err = %v", bad, err)
		}
	}
}

func TestLargeIndexIsTaskNotFound(t *testing.T) {
	doc := mustParse(t, canon)
	actionErr(t, doc, map[string]any{"action": "delete", "section": "Backlog", "index": 999}, 400, "task not found")
}

func sectionNames(b *Board) []string {
	out := make([]string, len(b.Sections))
	for i, s := range b.Sections {
		out[i] = s.Name
	}
	return out
}

func TestCyrillicBoardRoundTrip(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, FileNames[0]), []byte("# Задачи\n\n## Бэклог\n- Сделать отчёт @high\n"), 0o666); err != nil {
		t.Fatalf("write board: %v", err)
	}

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
