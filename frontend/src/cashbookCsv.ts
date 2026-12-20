// User-entered references must not become spreadsheet formulas on CSV import.
export function csvCell(value:string|number):string {const s=String(value);return '"'+(typeof value==='string'&&/^[\s]*[=+\-@]/.test(s)?"'"+s:s).replaceAll('"','""')+'"'}
