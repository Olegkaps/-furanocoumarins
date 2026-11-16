package identifier

import (
	"fmt"
	"regexp"
	"strings"
)

var cqlIdentifierPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*$`)

var cqlReservedIdentifiers = map[string]struct{}{
	"add": {}, "allow": {}, "alter": {}, "and": {}, "apply": {}, "as": {}, "asc": {}, "authorize": {},
	"batch": {}, "begin": {}, "by": {}, "create": {}, "delete": {}, "desc": {}, "drop": {}, "from": {},
	"grant": {}, "in": {}, "index": {}, "insert": {}, "into": {}, "is": {}, "keyspace": {}, "limit": {},
	"modify": {}, "not": {}, "null": {}, "of": {}, "on": {}, "or": {}, "order": {}, "password": {},
	"primary": {}, "rename": {}, "revoke": {}, "schema": {}, "select": {}, "set": {}, "table": {}, "to": {},
	"token": {}, "truncate": {}, "unlogged": {}, "update": {}, "use": {}, "using": {}, "view": {}, "where": {}, "with": {},
}

// ValidateIdentifier accepts only unquoted CQL identifiers. Import metadata is
// never quoted because names are reused by search/query builders, so rejecting
// unsafe names is clearer and safer than attempting context-dependent escaping.
func ValidateIdentifier(value string) error {
	if !cqlIdentifierPattern.MatchString(value) {
		return fmt.Errorf("invalid identifier %q: %s", value, invalidIdentifierCause(value))
	}
	if _, reserved := cqlReservedIdentifiers[strings.ToLower(value)]; reserved {
		return fmt.Errorf("invalid identifier %q: reserved keyword", value)
	}
	return nil
}

// ValidateTypeToken validates non-interpolated workbook type/modifier labels.
// CQL keywords are valid metadata tokens (for example "set" and "primary"),
// but punctuation and statement delimiters are not.
func ValidateTypeToken(value string) error {
	if !cqlIdentifierPattern.MatchString(value) {
		return fmt.Errorf("unsafe metadata type token %q: %s", value, invalidIdentifierCause(value))
	}
	return nil
}

// Called only after the shared identifier pattern has rejected the value.
func invalidIdentifierCause(value string) string {
	if value == "" {
		return "is empty"
	}

	if strings.Contains(value, " ") {
		return "contains a space; use underscores instead (labels may contain spaces)"
	}

	first := value[0]
	if !(first >= 'A' && first <= 'Z' || first >= 'a' && first <= 'z') {
		return fmt.Sprintf("starts with %q; must start with an ASCII letter", []rune(value)[0])
	}

	for _, r := range value {
		if !(r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_') {
			return fmt.Sprintf("contains invalid character %q; use only ASCII letters, digits, or underscores", r)
		}
	}

	return "must start with an ASCII letter and contain only letters, digits, or underscores"
}
