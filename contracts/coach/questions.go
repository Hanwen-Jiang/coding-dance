// Package coach embeds the same bilingual L1 prompts used by the web application.
package coach

import (
	_ "embed"
	"encoding/json"
	"strconv"
)

//go:embed questions.json
var data []byte

//go:embed brand.json
var brand []byte

var names map[string]string
var questions map[string]map[string]string

func init() {
	if err := json.Unmarshal(brand, &names); err != nil {
		panic(err)
	}
	if err := json.Unmarshal(data, &questions); err != nil {
		panic(err)
	}
}

func Name(locale string) string {
	if locale == "en" {
		return names["en"]
	}
	return names["zh"]
}

func FirstQuestion(id, locale string) string {
	n, err := strconv.Atoi(id)
	if err != nil {
		return ""
	}
	if locale != "en" {
		locale = "zh"
	}
	return questions[strconv.Itoa(n)][locale]
}
