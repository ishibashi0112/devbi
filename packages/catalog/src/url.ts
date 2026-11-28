// The links the admin console may show (design 12.4).

// Only http(s) or a relative place: never `javascript:` or any other scheme a link could run. Browsers drop tabs and
// line breaks inside a URL and spaces before it (`java\tscript:`), so none of those either.
// (No `i` flag: the JSON Schema's pattern has none, and it must refuse `JavaScript:` too.)
export const URL_PATTERN = /^(?:[Hh][Tt][Tt][Pp][Ss]?:\/\/[^\s\u0000-\u001f\u007f]+|(?![A-Za-z][A-Za-z0-9+.-]*:)(?!\/\/)[^\s\u0000-\u001f\u007f\\]*)$/;
export const URL_MESSAGE = "URL は https:// か http:// で始まるもの、または相対の場所だけ書けます";

/**
 * Whether a link is one the admin console may show: http(s) or a relative place. For a link made from a template
 * (`{dashboard}:…`, `{branch}:…`): the template passed this, but what was put in it may have made a scheme.
 */
export function isSafeUrl(link: string): boolean {
  return URL_PATTERN.test(link);
}
