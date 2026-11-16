package metadata

import (
	"bytes"
	"encoding/json"
	"fmt"
	"reflect"
	"sort"
	"strings"
)

// ValidationIssue identifies an existing validation failure in the JSON document.
type ValidationIssue struct {
	Path    []any  `json:"path"`
	Message string `json:"message"`
}

type ValidationError struct {
	Issues []ValidationIssue `json:"issues"`
}

func (e *ValidationError) Error() string { return e.Issues[0].Message }
func (e *ValidationError) err() error {
	if len(e.Issues) == 0 {
		return nil
	}
	return e
}
func (e *ValidationError) add(path []any, err error) {
	if path == nil {
		path = []any{}
	}
	for _, issue := range e.Issues {
		if reflect.DeepEqual(issue.Path, path) && issue.Message == err.Error() {
			return
		}
	}
	e.Issues = append(e.Issues, ValidationIssue{append([]any{}, path...), err.Error()})
}
func sheetIndex(d Document, name string) int {
	for i, s := range d.Sheets {
		if s.Name == name {
			return i
		}
	}
	return 0
}

// Locate decoder errors using the same typed decoding contract, without adding
// required fields or rejecting values encoding/json accepts.
func decodeIssues(data []byte, original error) error {
	issues := &ValidationError{}
	if len(data) > MaxDocumentBytes || !json.Valid(data) {
		issues.add(nil, original)
		return issues
	}
	var inspect func(json.RawMessage, reflect.Type, []any) json.RawMessage
	inspect = func(raw json.RawMessage, typ reflect.Type, path []any) json.RawMessage {
		if typ.Kind() == reflect.Pointer {
			typ = typ.Elem()
		}

		if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) && typ != reflect.TypeOf(Presentation{}) {
			return raw
		}
		if typ.Kind() == reflect.Struct {
			var fields map[string]json.RawMessage
			if json.Unmarshal(raw, &fields) == nil && fields != nil {

				known := map[string]reflect.Type{}
				for i := 0; i < typ.NumField(); i++ {
					field := typ.Field(i)
					known[strings.Split(field.Tag.Get("json"), ",")[0]] = field.Type
				}

				keys := make([]string, 0, len(fields))
				for key := range fields {
					keys = append(keys, key)
				}
				sort.Strings(keys)
				for _, key := range keys {
					value := fields[key]
					field, exists := known[key]
					if !exists {
						for name, t := range known {
							if strings.EqualFold(name, key) {
								field, exists = t, true
								break
							}
						}
					}

					next := append(append([]any{}, path...), key)
					if exists {
						fields[key] = inspect(value, field, next)
					} else {
						issues.add(next, fmt.Errorf("json: unknown field %q", key))
						delete(fields, key)
					}
				}

				if typ == reflect.TypeOf(Presentation{}) {
					for _, key := range []string{"apply", "order"} {
						value, ok := fields[key]
						if !ok {
							for name, v := range fields {
								if strings.EqualFold(name, key) {
									value, ok = v, true
									break
								}
							}
						}
						if !ok || bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
							cause := "is null"
							if !ok {
								cause = "is missing"
							}
							issues.add(append(append([]any{}, path...), key), fmt.Errorf("presentation %s %s", key, cause))
							if key == "order" {
								fields[key] = json.RawMessage(`1`)
							} else {
								fields[key] = json.RawMessage(`false`)
							}
						}
					}
				}

				encoded, _ := json.Marshal(fields)
				return encoded
			}
		}

		if typ.Kind() == reflect.Slice {
			var values []json.RawMessage
			if json.Unmarshal(raw, &values) == nil {
				for i, value := range values {
					values[i] = inspect(value, typ.Elem(), append(append([]any{}, path...), i))
				}

				encoded, _ := json.Marshal(values)
				return encoded
			}
		}

		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(reflect.New(typ).Interface()); err != nil {
			issues.add(path, err)

			if typ == reflect.TypeOf(Presentation{}) {
				return json.RawMessage(`{"apply":false,"order":1}`)
			}
			zero, _ := json.Marshal(reflect.New(typ).Elem().Interface())
			return zero
		}
		return raw
	}

	clean := inspect(data, reflect.TypeOf(Document{}), nil)
	// Reuse the shared rules on independently decoded fields. The original shape
	// issue owns failures caused by substituting that invalid field.
	if _, err := DecodeDraft(clean); err != nil {
		if semantic, ok := err.(*ValidationError); ok {
			shape := append([]ValidationIssue{}, issues.Issues...)
			for _, issue := range semantic.Issues {
				related := false
				for _, bad := range shape {
					n := min(len(bad.Path), len(issue.Path))
					if reflect.DeepEqual(bad.Path[:n], issue.Path[:n]) || undecodableDependency(bad.Path, issue) {
						related = true
						break
					}
				}
				if !related {
					issues.add(issue.Path, fmt.Errorf("%s", issue.Message))
				}
			}
		}
	}

	if len(issues.Issues) == 0 {
		issues.add(nil, original)
	}
	return issues
}

// Defer only rules that consume an undecodable dependency. Direct enum,
// range, order and duplicate-source checks remain independently meaningful.
func undecodableDependency(bad []any, issue ValidationIssue) bool {
	path, message := issue.Path, issue.Message
	sameSheet := len(bad) >= 2 && len(path) >= 2 && bad[0] == "sheets" && reflect.DeepEqual(bad[:2], path[:2])
	sameColumn := len(bad) >= 4 && len(path) >= 4 && reflect.DeepEqual(bad[:4], path[:4])
	sheetIdentity := len(bad) > 0 && bad[0] == "sheets" && (len(bad) < 3 || len(bad) == 3 && bad[2] == "name")
	columnField := ""
	if len(bad) >= 5 {
		columnField, _ = bad[4].(string)
	}
	columnIdentity := len(bad) >= 3 && bad[0] == "sheets" && bad[2] == "columns" && (len(bad) <= 4 || columnField == "name" || columnField == "primary_key")
	schema := len(bad) == 1 && bad[0] == "schema_version"

	switch {
	case strings.HasPrefix(message, "generated search source "):
		return schema || sheetIdentity || columnIdentity || columnField == "classification" || columnField == "hidden" || columnField == "external_sheet"
	case strings.HasPrefix(message, "generated search columns require "):
		return false
	case strings.Contains(message, " belongs to inferred "), strings.Contains(message, " is only available for "):
		if strings.HasPrefix(message, "count_column ") {
			return sameSheet && sheetIdentity
		}
		return sameSheet && sheetIdentity || sameColumn && (columnField == "domain" || columnField == "external_sheet")
	case strings.Contains(message, "requires exactly one primary key"):
		return sameSheet && (sheetIdentity || len(bad) >= 3 && bad[2] == "columns" && len(bad) <= 4 || columnField == "primary_key")
	case strings.HasPrefix(message, "count_column "):
		return sameSheet && (columnIdentity || columnField == "data_type")
	case strings.HasPrefix(message, "unknown external_sheet "), strings.HasPrefix(message, "cyclic external joins "), strings.HasPrefix(message, "ambiguous common column "):
		return schema || sheetIdentity || columnIdentity || columnField == "external_sheet"
	case strings.HasPrefix(message, "external column "):
		if strings.Contains(message, "must match the primary column") {
			return schema || sheetIdentity || columnIdentity || columnField == "external_sheet"
		}
		return sameColumn && columnField == "data_type"
	case strings.HasPrefix(message, "joined column "):
		return schema || sheetIdentity || len(bad) >= 4 && bad[2] == "columns" && columnField != "label" && columnField != "example"
	case strings.HasPrefix(message, "default_column "), strings.HasPrefix(message, "cyclic defaults "), strings.HasPrefix(message, "default column "):
		return sameSheet && (columnIdentity || columnField == "default_column")
	case message == "main sheet is required", message == "classification sheet is required":
		return sheetIdentity
	}
	return false
}
