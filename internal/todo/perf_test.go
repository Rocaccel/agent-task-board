package todo

import (
	"fmt"
	"strings"
	"testing"
)

func perfBoard(n int) string {
	var b strings.Builder
	b.WriteString("# Tasks\n\n## Backlog\n")
	for i := 1; i <= n; i++ {
		if i%3 == 0 {
			fmt.Fprintf(&b, "- Task %d @high @loop\n", i)
		} else {
			fmt.Fprintf(&b, "- Task %d plain words here some words\n", i)
		}
	}
	b.WriteString("\n## In Progress\n- Running @mid\n\n## Done\n- Finished\n")
	return b.String()
}

var perfSink any

func BenchmarkParse200(b *testing.B) {
	content := perfBoard(200)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		perfSink = Parse(content)
	}
}

func BenchmarkBuildBoard200(b *testing.B) {
	content := perfBoard(200)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		perfSink = BuildBoard("f", &content)
	}
}

func BenchmarkBuildBoard2000(b *testing.B) {
	content := perfBoard(2000)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		perfSink = BuildBoard("f", &content)
	}
}

func BenchmarkSort200(b *testing.B) {
	content := perfBoard(200)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		doc := Parse(content)
		SortSectionByPriority(FindSection(doc, "Backlog"))
		perfSink = Serialize(doc)
	}
}

func BenchmarkParseTask(b *testing.B) {
	line := "- Task 123 plain words here some words @high @loop"
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_, _, _ = parseTask(line)
	}
}

func BenchmarkExtractTags(b *testing.B) {
	line := "Task 123 plain words @high @loop"
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		perfSink = ExtractTags(line)
	}
}

func BenchmarkPrioRank(b *testing.B) {
	line := "Task 123 plain words @high @loop"
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		perfSink = PrioRank(line)
	}
}
