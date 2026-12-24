local b, mode, tool, ctx, marks = ...
local api, fn = vim.api, vim.fn

local kind = ({ v = 'v', V = 'V', ['\022'] = '\022', s = 'v', S = 'V', ['\019'] = '\022' })[mode]
if not kind then
  assert(tool ~= 'selection', 'No active visual selection')
  return ctx
end
local a, z = fn.getpos(marks and "'<" or 'v'), fn.getpos(marks and "'>" or '.')
local range = { start = math.min(a[2], z[2]), ['end'] = math.max(a[2], z[2]), mode = mode }
if tool == 'context' then
  ctx.selection = range
  return ctx
end
assert(
  range['end'] - range.start < 500
    and api.nvim_buf_get_offset(b, range['end'])
        - api.nvim_buf_get_offset(b, range.start - 1)
      <= 65536,
  'Selection too large'
)
range.text = table.concat(
  fn.getregion(a, z, { type = kind, exclusive = vim.o.selection == 'exclusive' }),
  '\n'
)
assert(#range.text <= 65536, 'Selection too large')
return range
