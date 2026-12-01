package library

import (
	"fmt"
	"strings"
	"unicode"
)

// VDF is a parsed Valve KeyValues ("VDF") text document. Values are either
// strings or nested *VDF maps. Keys are matched case-insensitively, as Steam does.
type VDF struct {
	keys   []string
	values map[string]any
}

// Get returns the value for key (case-insensitive).
func (v *VDF) Get(key string) any {
	if v == nil {
		return nil
	}
	return v.values[strings.ToLower(key)]
}

// Str returns a string value or "".
func (v *VDF) Str(key string) string {
	s, _ := v.Get(key).(string)
	return s
}

// Sub returns a nested map or nil.
func (v *VDF) Sub(key string) *VDF {
	s, _ := v.Get(key).(*VDF)
	return s
}

// Path walks nested keys.
func (v *VDF) Path(keys ...string) *VDF {
	cur := v
	for _, k := range keys {
		cur = cur.Sub(k)
		if cur == nil {
			return nil
		}
	}
	return cur
}

// Keys returns keys in document order (original case).
func (v *VDF) Keys() []string {
	if v == nil {
		return nil
	}
	return v.keys
}

func (v *VDF) set(k string, val any) {
	lk := strings.ToLower(k)
	if _, ok := v.values[lk]; !ok {
		v.keys = append(v.keys, k)
	}
	v.values[lk] = val
}

// ParseVDF parses VDF text.
func ParseVDF(src string) (*VDF, error) {
	p := &vdfParser{s: []rune(src)}
	root, err := p.parseObject(true)
	if err != nil {
		return nil, err
	}
	return root, nil
}

type vdfParser struct {
	s   []rune
	pos int
}

func (p *vdfParser) skip() {
	for p.pos < len(p.s) {
		c := p.s[p.pos]
		if unicode.IsSpace(c) {
			p.pos++
			continue
		}
		if c == '/' && p.pos+1 < len(p.s) && p.s[p.pos+1] == '/' {
			for p.pos < len(p.s) && p.s[p.pos] != '\n' {
				p.pos++
			}
			continue
		}
		// Conditionals like [$WIN32] are ignored.
		if c == '[' {
			for p.pos < len(p.s) && p.s[p.pos] != ']' {
				p.pos++
			}
			p.pos++
			continue
		}
		break
	}
}

func (p *vdfParser) token() (string, bool, error) {
	p.skip()
	if p.pos >= len(p.s) {
		return "", false, nil
	}
	c := p.s[p.pos]
	if c == '{' || c == '}' {
		p.pos++
		return string(c), true, nil
	}
	var b strings.Builder
	if c == '"' {
		p.pos++
		for p.pos < len(p.s) {
			c = p.s[p.pos]
			if c == '\\' && p.pos+1 < len(p.s) {
				n := p.s[p.pos+1]
				switch n {
				case 'n':
					b.WriteRune('\n')
				case 't':
					b.WriteRune('\t')
				case '\\', '"':
					b.WriteRune(n)
				default:
					b.WriteRune('\\')
					b.WriteRune(n)
				}
				p.pos += 2
				continue
			}
			if c == '"' {
				p.pos++
				return b.String(), false, nil
			}
			b.WriteRune(c)
			p.pos++
		}
		return "", false, fmt.Errorf("vdf: unterminated string")
	}
	for p.pos < len(p.s) && !unicode.IsSpace(p.s[p.pos]) && p.s[p.pos] != '{' && p.s[p.pos] != '}' && p.s[p.pos] != '"' {
		b.WriteRune(p.s[p.pos])
		p.pos++
	}
	return b.String(), false, nil
}

func (p *vdfParser) parseObject(root bool) (*VDF, error) {
	obj := &VDF{values: map[string]any{}}
	for {
		key, brace, err := p.token()
		if err != nil {
			return nil, err
		}
		if key == "" && !brace {
			if root {
				return obj, nil
			}
			return nil, fmt.Errorf("vdf: unexpected end of input")
		}
		if brace {
			if key == "}" && !root {
				return obj, nil
			}
			return nil, fmt.Errorf("vdf: unexpected %q at %d", key, p.pos)
		}
		val, vbrace, err := p.token()
		if err != nil {
			return nil, err
		}
		if vbrace && val == "{" {
			child, err := p.parseObject(false)
			if err != nil {
				return nil, err
			}
			obj.set(key, child)
			continue
		}
		if vbrace {
			return nil, fmt.Errorf("vdf: unexpected %q after key %q", val, key)
		}
		obj.set(key, val)
	}
}
