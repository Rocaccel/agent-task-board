// Package todo implements the Task Board domain: TODO.md parsing, task
// actions, board building and the atomic read-modify-write transaction.
package todo

import (
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// FileNames is the only board file name.
var FileNames = []string{"TODO.md"}

// CanonicalSections is the canonical column order.
var CanonicalSections = []string{"Backlog", "In Progress", "Done", "Stash"}

const canonicalText = "# Tasks\n\n## Backlog\n\n## In Progress\n\n## Done\n\n## Stash\n"

// CanonicalText is the initial content of a new project.
func CanonicalText() string { return canonicalText }

// HTTPError is a domain error carrying the status the HTTP layer must send.
type HTTPError struct {
	Status  int
	Message string
}

func (e *HTTPError) Error() string { return e.Message }

// StatusCode returns the HTTP status code for error inspection.
func (e *HTTPError) StatusCode() int { return e.Status }

// Errorf builds an HTTPError with a formatted message.
func Errorf(status int, format string, args ...any) *HTTPError {
	return &HTTPError{Status: status, Message: fmt.Sprintf(format, args...)}
}

// Section is one "## name" column.
type Section struct {
	Name  string
	Lines []string
}

// Doc is a parsed TODO.md: text before the first heading, then sections.
type Doc struct {
	EOL      string
	Preamble []string
	Sections []*Section
}

// Board is the JSON payload served by GET /api/board and pushed over SSE.
type Board struct {
	Folder   string         `json:"folder"`
	Exists   bool           `json:"exists"`
	Rev      string         `json:"rev"`
	Sections []BoardSection `json:"sections"`
}

// BoardSection is one column in the board payload.
type BoardSection struct {
	Name  string      `json:"name"`
	Tasks []BoardTask `json:"tasks"`
}

// BoardTask is one card in the board payload.
type BoardTask struct {
	Index int      `json:"index"`
	Text  string   `json:"text"`
	Done  bool     `json:"done"`
	Tags  []string `json:"tags"`
}

// TodoPath returns the board file of a project folder.
func TodoPath(folder string) string {
	return filepath.Join(folder, FileNames[0])
}

// ---------- TODO.md parsing ----------

// parseHeading matches a line starting with "## " and returns the section name.
func parseHeading(line string) (string, bool) {
	if !strings.HasPrefix(line, "## ") {
		return "", false
	}
	name := strings.TrimSpace(line[3:])
	if name == "" {
		return "", false
	}
	return name, true
}

// parseTask matches a task line "- [x] text" or "- text". Returns head and text.
func parseTask(line string) (head, text string, ok bool) {
	r := []rune(line)
	i := 0
	for i < len(r) && (r[i] == ' ' || r[i] == '\t') {
		i++
	}
	if i >= len(r) || r[i] != '-' {
		return "", "", false
	}
	j := i + 1
	for j < len(r) && (r[j] == ' ' || r[j] == '\t') {
		j++
	}
	if j == i+1 {
		return "", "", false
	}
	headEnd := j
	// Optional checkbox: "[", one of space/x/X, "]", then whitespace.
	if j+2 < len(r) && r[j] == '[' &&
		(r[j+1] == ' ' || r[j+1] == 'x' || r[j+1] == 'X') && r[j+2] == ']' {
		k := j + 3
		m := k
		for m < len(r) && (r[m] == ' ' || r[m] == '\t') {
			m++
		}
		if m > k {
			headEnd = m
		}
	}
	return string(r[:j]), strings.TrimSpace(string(r[headEnd:])), true
}

// splitLines splits on \n or \r\n.
func splitLines(content string) ([]string, string) {
	eol := "\n"
	if strings.Contains(content, "\r\n") {
		eol = "\r\n"
	}
	lines := strings.Split(content, "\n")
	for i, line := range lines {
		lines[i] = strings.TrimSuffix(line, "\r")
	}
	return lines, eol
}

// Parse splits TODO.md into preamble and sections.
func Parse(content string) *Doc {
	lines, eol := splitLines(content)
	doc := &Doc{EOL: eol, Preamble: []string{}, Sections: []*Section{}}
	var current *Section
	for _, line := range lines {
		name, ok := parseHeading(line)
		if ok {
			want := strings.ToLower(name)
			var dup *Section
			for _, s := range doc.Sections {
				if strings.ToLower(s.Name) == want {
					dup = s
					break
				}
			}
			if dup != nil {
				current = dup
				continue
			}
			current = &Section{Name: name, Lines: []string{}}
			doc.Sections = append(doc.Sections, current)
			continue
		}
		if current != nil {
			current.Lines = append(current.Lines, line)
		} else {
			doc.Preamble = append(doc.Preamble, line)
		}
	}
	return doc
}

// TasksOf returns the line indexes holding tasks in a section.
func TasksOf(s *Section) []int {
	out := []int{}
	for i, line := range s.Lines {
		if _, _, ok := parseTask(line); ok {
			out = append(out, i)
		}
	}
	return out
}

// TaskText returns the task text of a line, or "" when it is not a task.
func TaskText(line string) string {
	_, text, _ := parseTask(line)
	return text
}

// PlainTask normalizes a task line to "- text" and drops a legacy checkbox.
func PlainTask(line string) string {
	head, text, ok := parseTask(line)
	if !ok {
		return line
	}
	return head + text
}

// ExtractTags returns every @tag in the text.
func ExtractTags(text string) []string {
	out := []string{}
	r := []rune(text)
	for i := 0; i < len(r); i++ {
		if r[i] != '@' {
			continue
		}
		j := i + 1
		for j < len(r) && isTagChar(r[j]) {
			j++
		}
		if j > i+1 {
			out = append(out, string(r[i:j]))
		}
	}
	return out
}

func isTagChar(r rune) bool {
	return r == ':' || isTagCore(r)
}

// isTagCore is the tag alphabet without ':': word characters and '-'.
func isTagCore(r rune) bool {
	return r == '_' || r == '-' ||
		(r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
}

// FindSection resolves a section name case-insensitively.
func FindSection(doc *Doc, name string) *Section {
	want := strings.ToLower(strings.TrimSpace(name))
	if want == "" {
		return nil
	}
	for _, s := range doc.Sections {
		if strings.ToLower(s.Name) == want {
			return s
		}
	}
	return nil
}

// ---------- Priority ----------

type prioMatch struct {
	Start int
	End   int
	Kind  string
}

// findPrio matches @(high|mid|medium|low) at a word boundary.
func findPrio(text string) *prioMatch {
	r := []rune(text)
	for i := 0; i < len(r); i++ {
		if r[i] != '@' {
			continue
		}
		if i > 0 && r[i-1] != ' ' && r[i-1] != '\t' {
			continue
		}
		for _, kind := range []string{"high", "mid", "medium", "low"} {
			word := []rune(kind)
			end := i + 1 + len(word)
			if end > len(r) {
				continue
			}
			if !strings.EqualFold(string(r[i+1:end]), kind) {
				continue
			}
			if end < len(r) && r[end] != ' ' && r[end] != '\t' {
				continue
			}
			return &prioMatch{Start: i, End: end, Kind: strings.ToLower(kind)}
		}
	}
	return nil
}

// PrioRank ranks a task: high 0, mid 1, low 2, none 3.
func PrioRank(text string) int {
	m := findPrio(text)
	if m == nil {
		return 3
	}
	switch m.Kind {
	case "high":
		return 0
	case "low":
		return 2
	default:
		return 1
	}
}

// CyclePrio walks none -> @low -> @mid -> @high -> none.
func CyclePrio(text string) string {
	m := findPrio(text)
	next := "low"
	if m != nil {
		switch m.Kind {
		case "low":
			next = "mid"
		case "mid", "medium":
			next = "high"
		default:
			next = ""
		}
	}
	base := text
	if m != nil {
		r := []rune(text)
		before := strings.TrimRight(string(r[:m.Start]), " \t")
		after := strings.TrimLeft(string(r[m.End:]), " \t")
		if before != "" && after != "" {
			base = before + " " + after
		} else {
			base = before + after
		}
	}
	if next == "" {
		return base
	}
	if base != "" {
		return base + " @" + next
	}
	return "@" + next
}

// SortSectionByPriority orders task lines by priority, stable within a rank.
func SortSectionByPriority(sec *Section) {
	positions := TasksOf(sec)
	texts := make([]string, len(positions))
	for i, pos := range positions {
		texts[i] = sec.Lines[pos]
	}
	order := make([]int, len(texts))
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(a, b int) bool {
		return PrioRank(TaskText(texts[order[a]])) < PrioRank(TaskText(texts[order[b]]))
	})
	sorted := make([]string, len(texts))
	for k, src := range order {
		sorted[k] = texts[src]
	}
	for k, pos := range positions {
		sec.Lines[pos] = sorted[k]
	}
}

// ---------- Sections ----------

// AddSection inserts a missing section and returns it.
func AddSection(doc *Doc, name string) *Section {
	canon := make([]string, len(CanonicalSections))
	for i, s := range CanonicalSections {
		canon[i] = strings.ToLower(s)
	}
	rank := indexOf(canon, strings.ToLower(name))
	at := len(doc.Sections)
	if rank >= 0 {
		for i, s := range doc.Sections {
			if indexOf(canon, strings.ToLower(s.Name)) > rank {
				at = i
				break
			}
		}
	}
	if at > 0 {
		prev := doc.Sections[at-1]
		if len(prev.Lines) > 0 && strings.TrimSpace(prev.Lines[len(prev.Lines)-1]) != "" {
			prev.Lines = append(prev.Lines, "")
		}
	}
	sec := &Section{Name: name, Lines: []string{""}}
	doc.Sections = append(doc.Sections, nil)
	copy(doc.Sections[at+1:], doc.Sections[at:])
	doc.Sections[at] = sec
	return sec
}

func indexOf(items []string, want string) int {
	for i, s := range items {
		if s == want {
			return i
		}
	}
	return -1
}

// InsertLineFor returns the line index for a task of the given ordinal.
func InsertLineFor(section *Section, ordinal int, tasks []int) int {
	if ordinal < len(tasks) {
		return tasks[ordinal]
	}
	if len(tasks) > 0 {
		return tasks[len(tasks)-1] + 1
	}
	for i := len(section.Lines) - 1; i >= 0; i-- {
		if strings.TrimSpace(section.Lines[i]) != "" {
			return i + 1
		}
	}
	return 0
}

// ---------- Serialization ----------

// Serialize renders a document back to text.
func Serialize(doc *Doc) string {
	out := make([]string, 0, len(doc.Preamble)+len(doc.Sections)*2)
	out = append(out, doc.Preamble...)
	for _, s := range doc.Sections {
		out = append(out, "## "+s.Name)
		out = append(out, s.Lines...)
	}
	text := strings.Join(out, doc.EOL)
	if !strings.HasSuffix(text, doc.EOL) {
		text += doc.EOL
	}
	return text
}

// RevOf hashes the file content the client last saw.
func RevOf(content *string) string {
	body := ""
	if content != nil {
		body = *content
	}
	sum := sha1.Sum([]byte(body))
	return hex.EncodeToString(sum[:])
}

// BuildBoard turns file content into the JSON board. A nil content means the
// file does not exist.
func BuildBoard(folder string, content *string) *Board {
	exists := content != nil
	doc := &Doc{EOL: "\n", Preamble: []string{}, Sections: []*Section{}}
	if exists {
		doc = Parse(*content)
	}
	board := &Board{
		Folder:   folder,
		Exists:   exists,
		Rev:      RevOf(content),
		Sections: make([]BoardSection, 0, len(doc.Sections)),
	}
	for _, s := range doc.Sections {
		bs := BoardSection{Name: s.Name, Tasks: []BoardTask{}}
		for i, lineIdx := range TasksOf(s) {
			text := TaskText(s.Lines[lineIdx])
			bs.Tasks = append(bs.Tasks, BoardTask{
				Index: i,
				Text:  text,
				Done:  strings.ToLower(s.Name) == "done",
				Tags:  ExtractTags(text),
			})
		}
		board.Sections = append(board.Sections, bs)
	}
	return board
}

// ---------- File IO ----------

// ReadTodo reads the board file; nil means ENOENT.
func ReadTodo(folder string) (*string, error) {
	data, err := os.ReadFile(TodoPath(folder))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	text := string(data)
	return &text, nil
}

// ReadBoard reads the file and builds the board payload.
func ReadBoard(folder string) (*Board, error) {
	content, err := ReadTodo(folder)
	if err != nil {
		return nil, err
	}
	return BuildBoard(folder, content), nil
}

// WriteAtomic writes through a temp file and renames it into place.
func WriteAtomic(filePath, text string) error {
	tmp := filePath + ".tmp"
	if err := os.WriteFile(tmp, []byte(text), 0o666); err != nil {
		return err
	}
	return os.Rename(tmp, filePath)
}

// ---------- Mutation ----------

// Mutate applies one action to a project's TODO.md and returns the new text
// and board.
func Mutate(folder string, body map[string]any) (string, *Board, error) {
	filePath := TodoPath(folder)
	content, err := ReadTodo(folder)
	if err != nil {
		return "", nil, err
	}

	// Stale-board check via rev.
	if revValue, ok := body["rev"].(string); ok && revValue != "" {
		if RevOf(content) != revValue {
			return "", nil, Errorf(409, "stale board")
		}
	}

	var doc *Doc
	if content == nil {
		doc = &Doc{EOL: "\n", Preamble: []string{"# Tasks", ""}, Sections: []*Section{}}
		for _, name := range CanonicalSections {
			doc.Sections = append(doc.Sections, &Section{Name: name, Lines: []string{""}})
		}
	} else {
		doc = Parse(*content)
	}

	if err := ApplyAction(doc, body); err != nil {
		return "", nil, err
	}

	text := Serialize(doc)
	if err := WriteAtomic(filePath, text); err != nil {
		return "", nil, err
	}
	return text, BuildBoard(folder, &text), nil
}

func requireInt(value any, field string) (int, error) {
	switch v := value.(type) {
	case float64:
		n := int(v)
		if float64(n) != v || n < 0 {
			return 0, Errorf(400, "%s must be a non-negative integer", field)
		}
		return n, nil
	case int:
		if v < 0 {
			return 0, Errorf(400, "%s must be a non-negative integer", field)
		}
		return v, nil
	case int64:
		if v < 0 {
			return 0, Errorf(400, "%s must be a non-negative integer", field)
		}
		return int(v), nil
	case string:
		n, err := strconv.Atoi(strings.TrimSpace(v))
		if err != nil || n < 0 {
			return 0, Errorf(400, "%s must be a non-negative integer", field)
		}
		return n, nil
	default:
		return 0, Errorf(400, "%s must be a non-negative integer", field)
	}
}

func requireTask(tasks []int, value any, field string) (int, error) {
	n, err := requireInt(value, field)
	if err != nil {
		return 0, err
	}
	if n >= len(tasks) {
		return 0, Errorf(400, "task not found")
	}
	return tasks[n], nil
}

func RequireSection(doc *Doc, value any) (*Section, error) {
	name, ok := value.(string)
	if !ok {
		return nil, Errorf(400, "section not found: %v", value)
	}
	if sec := FindSection(doc, name); sec != nil {
		return sec, nil
	}
	return nil, Errorf(400, "section not found: %s", name)
}

func RequireSectionName(value any, field string) (string, error) {
	name, ok := value.(string)
	if !ok || name == "" {
		return "", Errorf(400, "%s required", field)
	}
	if strings.ContainsAny(name, "\r\n") {
		return "", Errorf(400, "%s must be a single line", field)
	}
	return name, nil
}

// ApplyAction mutates the parsed document.
func ApplyAction(doc *Doc, body map[string]any) error {
	actionValue, ok := body["action"].(string)
	if !ok {
		return Errorf(400, "unknown action: %v", body["action"])
	}

	switch actionValue {
	case "delete":
		sec, err := RequireSection(doc, body["section"])
		if err != nil {
			return err
		}
		t, err := requireTask(TasksOf(sec), body["index"], "index")
		if err != nil {
			return err
		}
		sec.Lines = append(sec.Lines[:t], sec.Lines[t+1:]...)

	case "edit":
		sec, err := RequireSection(doc, body["section"])
		if err != nil {
			return err
		}
		t, err := requireTask(TasksOf(sec), body["index"], "index")
		if err != nil {
			return err
		}
		text := ""
		if s, ok := body["text"].(string); ok {
			text = strings.TrimSpace(s)
		}
		if text == "" {
			return Errorf(400, "text required")
		}
		if strings.ContainsAny(text, "\r\n") {
			return Errorf(400, "text must be a single line")
		}
		head, _, _ := parseTask(sec.Lines[t])
		sec.Lines[t] = head + StripSysTags(text)

	case "move":
		from := body["from"].(map[string]any)
		src, err := RequireSection(doc, from["section"])
		if err != nil {
			return err
		}
		srcTask, err := requireTask(TasksOf(src), from["index"], "from.index")
		if err != nil {
			return err
		}
		line := src.Lines[srcTask]
		src.Lines = append(src.Lines[:srcTask], src.Lines[srcTask+1:]...)

		to := body["to"].(map[string]any)
		toName, err := RequireSectionName(to["section"], "to.section")
		if err != nil {
			return err
		}
		dst := FindSection(doc, toName)
		if dst == nil {
			dst = AddSection(doc, toName)
		}
		dstTasks := TasksOf(dst)
		ordinal, err := requireInt(to["index"], "to.index")
		if err != nil {
			return err
		}
		if ordinal > len(dstTasks) {
			return Errorf(400, "to.index out of range")
		}
		at := InsertLineFor(dst, ordinal, dstTasks)
		insertLine(dst, at, PlainTask(line))

	case "priority":
		sec, err := RequireSection(doc, body["section"])
		if err != nil {
			return err
		}
		t, err := requireTask(TasksOf(sec), body["index"], "index")
		if err != nil {
			return err
		}
		head, text, _ := parseTask(sec.Lines[t])
		sec.Lines[t] = head + CyclePrio(text)

	case "sort":
		sec, err := RequireSection(doc, body["section"])
		if err != nil {
			return err
		}
		SortSectionByPriority(sec)

	case "clear":
		sec, err := RequireSection(doc, body["section"])
		if err != nil {
			return err
		}
		rest := []string{}
		for _, line := range sec.Lines {
			if _, text, ok := parseTask(line); ok && !hasLoopTag(text) {
				continue
			}
			if strings.TrimSpace(line) == "" && (len(rest) == 0 || strings.TrimSpace(rest[len(rest)-1]) == "") {
				continue
			}
			rest = append(rest, line)
		}
		if len(rest) == 0 {
			rest = []string{""}
		}
		sec.Lines = rest

	case "add":
		section, err := RequireSectionName(body["section"], "section")
		if err != nil {
			return err
		}
		text := ""
		if s, ok := body["text"].(string); ok {
			text = strings.TrimSpace(s)
		}
		if text == "" {
			return Errorf(400, "text required")
		}
		if strings.ContainsAny(text, "\r\n") {
			return Errorf(400, "text must be a single line")
		}
		sec := FindSection(doc, section)
		if sec == nil {
			sec = AddSection(doc, section)
		}
		at := InsertLineFor(sec, 0, TasksOf(sec))
		insertLine(sec, at, "- "+StripSysTags(text))

	default:
		return Errorf(400, "unknown action: %s", actionValue)
	}
	return nil
}

func insertLine(sec *Section, at int, line string) {
	sec.Lines = append(sec.Lines, "")
	copy(sec.Lines[at+1:], sec.Lines[at:])
	sec.Lines[at] = line
}

// hasLoopTag matches /@loop(?![\w-])/i: the tag must not continue with a word
// character or a dash.
func hasLoopTag(text string) bool {
	r := []rune(text)
	for i := 0; i < len(r); i++ {
		if r[i] != '@' {
			continue
		}
		if i+5 > len(r) || !strings.EqualFold(string(r[i+1:i+5]), "loop") {
			continue
		}
		if i+5 == len(r) || !isWordOrDash(r[i+5]) {
			return true
		}
	}
	return false
}

// isWordOrDash stops the @loop lookahead (`(?![\w-])`): a word character or a
// dash right after "@loop" means it is a different tag.
func isWordOrDash(r rune) bool {
	return isTagCore(r)
}

// StripSysTags removes legacy @created/@edited markers and collapses spaces.
func StripSysTags(text string) string {
	r := []rune(text)
	var b strings.Builder
	for i := 0; i < len(r); {
		if r[i] == '@' {
			matched := false
			for _, word := range []string{"created", "edited"} {
				w := []rune(word)
				colon := i + 1 + len(w)
				if colon < len(r) &&
					strings.EqualFold(string(r[i+1:colon]), word) &&
					r[colon] == ':' {
					j := colon + 1
					for j < len(r) && r[j] != ' ' && r[j] != '\t' {
						j++
					}
					i = j
					matched = true
					break
				}
			}
			if matched {
				continue
			}
		}
		b.WriteRune(r[i])
		i++
	}
	return strings.Join(strings.Fields(b.String()), " ")
}
