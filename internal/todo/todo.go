// Package todo implements the Task Board domain: TODO.md parsing, task
// actions, board building and the atomic read-modify-write transaction.
//
// It is a faithful port of lib.js from agent-task-board 0.29.1. The
// JavaScript behavior is kept on purpose, including its quirks: legacy
// checkboxes, case-insensitive section names, CRLF preservation, permissive
// number coercion for task indexes and JavaScript whitespace rules.
package todo

import (
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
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

// ---------- JavaScript compatibility helpers ----------

// jsUndefined marks a missing object key. The domain reports "undefined" for
// it, while an explicit JSON null reports "null" — the same strings the
// JavaScript original produces.
type jsUndefined struct{}

var jsUndefinedValue = jsUndefined{}

// jsSpace reports whether r is whitespace for JavaScript's \s. It differs from
// unicode.IsSpace: JavaScript excludes U+0085 and includes U+FEFF.
func jsSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', '\u00a0', '\u1680',
		'\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff':
		return true
	}
	return r >= '\u2000' && r <= '\u200a'
}

func trimJS(s string) string      { return strings.TrimFunc(s, jsSpace) }
func trimRightJS(s string) string { return strings.TrimRightFunc(s, jsSpace) }
func trimLeftJS(s string) string  { return strings.TrimLeftFunc(s, jsSpace) }

func normalizeName(s string) string { return strings.ToLower(trimJS(s)) }

// JSString mimics String(value) for the values JSON can produce, including
// the undefined marker.
func JSString(v any) string { return jsString(v) }

func jsString(v any) string {
	switch x := v.(type) {
	case jsUndefined:
		return "undefined"
	case nil:
		return "null"
	case string:
		return x
	case bool:
		if x {
			return "true"
		}
		return "false"
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case map[string]any:
		return "[object Object]"
	case []any:
		parts := make([]string, len(x))
		for i, item := range x {
			if item == nil || isUndefined(item) {
				parts[i] = ""
			} else {
				parts[i] = jsString(item)
			}
		}
		return strings.Join(parts, ",")
	default:
		return fmt.Sprint(x)
	}
}

func isUndefined(v any) bool {
	_, ok := v.(jsUndefined)
	return ok
}

// jsNumber mimics Number(value).
func jsNumber(v any) (float64, bool) {
	switch x := v.(type) {
	case jsUndefined:
		return 0, false
	case nil:
		return 0, true
	case bool:
		if x {
			return 1, true
		}
		return 0, true
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return 0, false
		}
		return x, true
	case string:
		s := trimJS(x)
		if s == "" {
			return 0, true
		}
		if n, ok := parseJSNumber(s); ok {
			return n, true
		}
		return 0, false
	case []any:
		switch len(x) {
		case 0:
			return 0, true
		case 1:
			return jsNumber(x[0])
		default:
			return 0, false
		}
	default:
		return 0, false
	}
}

// parseJSNumber accepts the string forms Number() accepts that strconv does
// not: hex, binary and octal literals.
func parseJSNumber(s string) (float64, bool) {
	sign := 1.0
	body := s
	if strings.HasPrefix(body, "+") {
		body = body[1:]
	} else if strings.HasPrefix(body, "-") {
		sign = -1
		body = body[1:]
	}
	base := 0
	switch {
	case strings.HasPrefix(body, "0x"), strings.HasPrefix(body, "0X"):
		base, body = 16, body[2:]
	case strings.HasPrefix(body, "0b"), strings.HasPrefix(body, "0B"):
		base, body = 2, body[2:]
	case strings.HasPrefix(body, "0o"), strings.HasPrefix(body, "0O"):
		base, body = 8, body[2:]
	}
	if base != 0 {
		if body == "" {
			return 0, false
		}
		n, err := strconv.ParseUint(body, base, 64)
		if err != nil {
			return 0, false
		}
		return sign * float64(n), true
	}
	n, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
		return 0, false
	}
	return n, true
}

// jsInteger mimics Number(value) followed by Number.isInteger.
func jsInteger(v any) (float64, bool) {
	n, ok := jsNumber(v)
	if !ok || math.Trunc(n) != n {
		return 0, false
	}
	return n, true
}

// JSTruthy mimics JavaScript truthiness for JSON values.
func JSTruthy(v any) bool { return jsTruthy(v) }

func jsTruthy(v any) bool {
	switch x := v.(type) {
	case jsUndefined, nil:
		return false
	case bool:
		return x
	case string:
		return x != ""
	case float64:
		return x != 0 && !math.IsNaN(x)
	}
	return true
}

// member mimics `value.key` for an object; anything else yields undefined.
func member(v any, key string) any {
	m, ok := v.(map[string]any)
	if !ok {
		return jsUndefinedValue
	}
	if val, ok := m[key]; ok {
		return val
	}
	return jsUndefinedValue
}

// Field returns an object field, or the undefined marker when it is absent.
func Field(m map[string]any, key string) any {
	if m == nil {
		return jsUndefinedValue
	}
	if v, ok := m[key]; ok {
		return v
	}
	return jsUndefinedValue
}

// AndMember mimics `value && value.key` including the falsy left operand.
func AndMember(v any, key string) any {
	if !jsTruthy(v) {
		return v
	}
	return member(v, key)
}

// ---------- TODO.md parsing ----------

// parseHeading matches /^##\s+(\S.*?)\s*$/ without a regexp, so JavaScript
// whitespace behaves the same.
func parseHeading(line string) (string, bool) {
	r := []rune(line)
	if len(r) < 2 || r[0] != '#' || r[1] != '#' {
		return "", false
	}
	i := 2
	for i < len(r) && jsSpace(r[i]) {
		i++
	}
	if i == 2 || i >= len(r) {
		return "", false
	}
	end := len(r)
	for end > i && jsSpace(r[end-1]) {
		end--
	}
	return string(r[i:end]), true
}

// parseTask matches /^(\s*-\s+)(?:\[([ xX])\]\s+)?(.*)$/. head is group 1
// (without a legacy checkbox), text is group 3.
func parseTask(line string) (head, text string, ok bool) {
	r := []rune(line)
	i := 0
	for i < len(r) && jsSpace(r[i]) {
		i++
	}
	if i >= len(r) || r[i] != '-' {
		return "", "", false
	}
	j := i + 1
	for j < len(r) && jsSpace(r[j]) {
		j++
	}
	if j == i+1 {
		return "", "", false
	}
	headEnd := j
	// Optional legacy checkbox: "[", one of space/x/X, "]", then whitespace.
	if j+2 < len(r) && r[j] == '[' &&
		(r[j+1] == ' ' || r[j+1] == 'x' || r[j+1] == 'X') && r[j+2] == ']' {
		k := j + 3
		m := k
		for m < len(r) && jsSpace(r[m]) {
			m++
		}
		if m > k {
			headEnd = m
		}
	}
	return string(r[:j]), string(r[headEnd:]), true
}

// splitLines splits on /\r?\n/; eol is "\r\n" when any line ends that way.
func splitLines(content string) ([]string, string) {
	eol := "\n"
	if strings.Contains(content, "\r\n") {
		eol = "\r\n"
	}
	var lines []string
	start := 0
	for i := 0; i < len(content); i++ {
		if content[i] != '\n' {
			continue
		}
		end := i
		if end > start && content[end-1] == '\r' {
			end--
		}
		lines = append(lines, content[start:end])
		start = i + 1
	}
	lines = append(lines, content[start:])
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
			want := normalizeName(name)
			var dup *Section
			for _, s := range doc.Sections {
				if normalizeName(s.Name) == want {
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
	return head + trimRightJS(text)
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

// isTagChar matches the JavaScript \w class plus ':' and '-', which is what
// extractTags' /@[\w:-]+/ accepts.
func isTagChar(r rune) bool {
	return r == '_' || r == ':' || r == '-' ||
		(r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
}

// FindSection resolves a section name case-insensitively.
func FindSection(doc *Doc, name string) *Section {
	want := normalizeName(name)
	if want == "" {
		return nil
	}
	for _, s := range doc.Sections {
		if normalizeName(s.Name) == want {
			return s
		}
	}
	return nil
}

type prioMatch struct {
	Start int // rune index of '@'
	End   int // rune index just after the tag
	Kind  string
}

// findPrio matches /(^|\s)@(high|mid|medium|low)(?=\s|$)/i.
func findPrio(text string) *prioMatch {
	r := []rune(text)
	for i, c := range r {
		if c != '@' {
			continue
		}
		if i > 0 && !jsSpace(r[i-1]) {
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
			if end < len(r) && !jsSpace(r[end]) {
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
		before := trimRightJS(string(r[:m.Start]))
		after := trimLeftJS(string(r[m.End:]))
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

// AddSection inserts a missing section and returns it.
func AddSection(doc *Doc, name string) *Section {
	canon := make([]string, len(CanonicalSections))
	for i, s := range CanonicalSections {
		canon[i] = strings.ToLower(s)
	}
	rank := indexOf(canon, normalizeName(name))
	at := len(doc.Sections)
	if rank >= 0 {
		for i, s := range doc.Sections {
			if indexOf(canon, normalizeName(s.Name)) > rank {
				at = i
				break
			}
		}
	}
	if at > 0 {
		prev := doc.Sections[at-1]
		if len(prev.Lines) > 0 && trimJS(prev.Lines[len(prev.Lines)-1]) != "" {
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
		if trimJS(section.Lines[i]) != "" {
			return i + 1
		}
	}
	return 0
}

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
				Done:  normalizeName(s.Name) == "done",
				Tags:  ExtractTags(text),
			})
		}
		board.Sections = append(board.Sections, bs)
	}
	return board
}

// decodeUTF8 decodes bytes the way Node decodes a UTF-8 buffer: invalid
// sequences become U+FFFD per maximal subpart instead of failing.
func decodeUTF8(b []byte) string {
	var sb strings.Builder
	sb.Grow(len(b))
	for i := 0; i < len(b); {
		c := b[i]
		if c < 0x80 {
			sb.WriteByte(c)
			i++
			continue
		}
		var need int
		var cp rune
		lower, upper := byte(0x80), byte(0xbf)
		switch {
		case c >= 0xc2 && c <= 0xdf:
			need, cp = 1, rune(c&0x1f)
		case c == 0xe0:
			need, cp, lower = 2, rune(c&0x0f), 0xa0
		case c >= 0xe1 && c <= 0xec:
			need, cp = 2, rune(c&0x0f)
		case c == 0xed:
			need, cp, upper = 2, rune(c&0x0f), 0x9f
		case c >= 0xee && c <= 0xef:
			need, cp = 2, rune(c&0x0f)
		case c == 0xf0:
			need, cp, lower = 3, rune(c&0x07), 0x90
		case c >= 0xf1 && c <= 0xf3:
			need, cp = 3, rune(c&0x07)
		case c == 0xf4:
			need, cp, upper = 3, rune(c&0x07), 0x8f
		default:
			sb.WriteRune(utf8.RuneError)
			i++
			continue
		}
		j := i + 1
		consumed := 0
		for k := 0; k < need; k++ {
			if j >= len(b) {
				break
			}
			lo, hi := byte(0x80), byte(0xbf)
			if k == 0 {
				lo, hi = lower, upper
			}
			if b[j] < lo || b[j] > hi {
				break
			}
			cp = cp<<6 | rune(b[j]&0x3f)
			j++
			consumed++
		}
		if consumed < need {
			sb.WriteRune(utf8.RuneError)
			i = j
			continue
		}
		sb.WriteRune(cp)
		i = j
	}
	return sb.String()
}

// ReadTodo reads the board file; nil means ENOENT.
func ReadTodo(folder string) (*string, error) {
	data, err := os.ReadFile(TodoPath(folder))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	text := decodeUTF8(data)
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

// WriteAtomic writes through a temp file and renames it into place. On
// Windows a reader can briefly block the swap, so the rename retries.
func WriteAtomic(filePath, text string) error {
	tmp := filePath + ".tmp" + strconv.Itoa(os.Getpid()) + "-" +
		strconv.FormatInt(time.Now().UnixMilli(), 10)
	if err := os.WriteFile(tmp, []byte(text), 0o666); err != nil {
		return err
	}
	for attempt := 0; ; attempt++ {
		err := os.Rename(tmp, filePath)
		if err == nil {
			return nil
		}
		if isRetryableRename(err) && attempt < 30 {
			time.Sleep(10 * time.Millisecond)
			continue
		}
		_ = os.Remove(tmp)
		return err
	}
}

// isRetryableRename matches the Node retry rule: EPERM or EACCES. Windows
// leaves a just-read file briefly locked, which surfaces as a sharing
// violation instead, so those errno values retry too.
func isRetryableRename(err error) bool {
	if errors.Is(err, fs.ErrPermission) {
		return true
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		switch uintptr(errno) {
		case 5, 32, 33: // ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION
			return true
		}
	}
	msg := err.Error()
	return strings.Contains(msg, "being used by another process") ||
		strings.Contains(msg, "process cannot access the file")
}

// Mutate applies one action to a project's TODO.md and returns the new text
// and board.
func Mutate(folder string, body map[string]any) (string, *Board, error) {
	filePath := TodoPath(folder)
	content, err := ReadTodo(folder)
	if err != nil {
		return "", nil, err
	}
	revValue := Field(body, "rev")
	if _, isUndefined := revValue.(jsUndefined); !isUndefined {
		text, isText := revValue.(string)
		if !isText || RevOf(content) != text {
			return "", nil, Errorf(409, "stale board")
		}
	}
	var doc *Doc
	if content == nil {
		doc = &Doc{EOL: osEOL(), Preamble: []string{"# Tasks", ""}, Sections: []*Section{}}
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
	again, err := ReadTodo(folder)
	if err != nil {
		return "", nil, err
	}
	if !sameContent(again, content) {
		return "", nil, Errorf(409, "stale board")
	}
	if err := WriteAtomic(filePath, text); err != nil {
		return "", nil, err
	}
	return text, BuildBoard(folder, &text), nil
}

func sameContent(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func osEOL() string {
	if filepath.Separator == '\\' {
		return "\r\n"
	}
	return "\n"
}

// requireInt mimics requireInt: Number(value), an integer, not negative.
func requireInt(value any, field string) (float64, error) {
	n, ok := jsInteger(value)
	if !ok || n < 0 {
		return 0, Errorf(400, "%s must be a non-negative integer", field)
	}
	return n, nil
}

// requireTask resolves a task by ordinal index.
func requireTask(tasks []int, value any, field string) (int, error) {
	n, err := requireInt(value, field)
	if err != nil {
		return 0, err
	}
	if n >= float64(len(tasks)) {
		return 0, Errorf(400, "task not found")
	}
	return tasks[int(n)], nil
}

// RequireSection resolves a section, reporting it like the original.
func RequireSection(doc *Doc, value any) (*Section, error) {
	name, ok := value.(string)
	if ok {
		if sec := FindSection(doc, name); sec != nil {
			return sec, nil
		}
	}
	return nil, Errorf(400, "section not found: %s", jsString(value))
}

// RequireSectionName validates a section name used to create a heading.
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

// ApplyAction mutates the parsed document. All validation errors carry the
// same status and wording as lib.js.
func ApplyAction(doc *Doc, body map[string]any) error {
	actionValue := Field(body, "action")
	action, actionIsString := actionValue.(string)
	if !actionIsString {
		return Errorf(400, "unknown action: %s", jsString(actionValue))
	}
	switch action {
	case "delete":
		sec, err := RequireSection(doc, Field(body, "section"))
		if err != nil {
			return err
		}
		t, err := requireTask(TasksOf(sec), Field(body, "index"), "index")
		if err != nil {
			return err
		}
		sec.Lines = append(sec.Lines[:t], sec.Lines[t+1:]...)
	case "edit":
		sec, err := RequireSection(doc, Field(body, "section"))
		if err != nil {
			return err
		}
		t, err := requireTask(TasksOf(sec), Field(body, "index"), "index")
		if err != nil {
			return err
		}
		text := ""
		if s, ok := Field(body, "text").(string); ok {
			text = trimJS(s)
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
		src, err := RequireSection(doc, AndMember(Field(body, "from"), "section"))
		if err != nil {
			return err
		}
		fromIndex := AndMember(Field(body, "from"), "index")
		srcTask, err := requireTask(TasksOf(src), fromIndex, "from.index")
		if err != nil {
			return err
		}
		line := src.Lines[srcTask]
		src.Lines = append(src.Lines[:srcTask], src.Lines[srcTask+1:]...)

		toName, err := RequireSectionName(AndMember(Field(body, "to"), "section"), "to.section")
		if err != nil {
			return err
		}
		dst := FindSection(doc, toName)
		if dst == nil {
			dst = AddSection(doc, toName)
		}
		dstTasks := TasksOf(dst)
		ordinal, err := requireInt(AndMember(Field(body, "to"), "index"), "to.index")
		if err != nil {
			return err
		}
		if ordinal > float64(len(dstTasks)) {
			return Errorf(400, "to.index out of range")
		}
		at := InsertLineFor(dst, int(ordinal), dstTasks)
		insertLine(dst, at, PlainTask(line))
	case "priority":
		sec, err := RequireSection(doc, Field(body, "section"))
		if err != nil {
			return err
		}
		t, err := requireTask(TasksOf(sec), Field(body, "index"), "index")
		if err != nil {
			return err
		}
		head, text, _ := parseTask(sec.Lines[t])
		sec.Lines[t] = head + CyclePrio(text)
	case "sort":
		sec, err := RequireSection(doc, Field(body, "section"))
		if err != nil {
			return err
		}
		SortSectionByPriority(sec)
	case "clear":
		sec, err := RequireSection(doc, Field(body, "section"))
		if err != nil {
			return err
		}
		rest := []string{}
		for _, line := range sec.Lines {
			if _, text, ok := parseTask(line); ok && !hasLoopTag(text) {
				continue
			}
			if trimJS(line) == "" && (len(rest) == 0 || trimJS(rest[len(rest)-1]) == "") {
				continue
			}
			rest = append(rest, line)
		}
		if len(rest) == 0 {
			rest = []string{""}
		}
		sec.Lines = rest
	case "add":
		section, err := RequireSectionName(Field(body, "section"), "section")
		if err != nil {
			return err
		}
		text := ""
		if s, ok := Field(body, "text").(string); ok {
			text = trimJS(s)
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
		return Errorf(400, "unknown action: %s", action)
	}
	return nil
}

// insertLine is Array.prototype.splice(index, 0, value) on a string slice.
func insertLine(sec *Section, at int, line string) {
	sec.Lines = append(sec.Lines, "")
	copy(sec.Lines[at+1:], sec.Lines[at:])
	sec.Lines[at] = line
}

// hasLoopTag matches /@loop(?![\w-])/i: the tag must not continue with a word
// character or a dash, but ':' is allowed (it is not part of [\w-]).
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

func isWordOrDash(r rune) bool {
	return r == '_' || r == '-' ||
		(r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z')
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
					for j < len(r) && !jsSpace(r[j]) {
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
	return strings.Join(strings.FieldsFunc(b.String(), jsSpace), " ")
}
