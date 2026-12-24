local api, fn = vim.api, vim.fn

local VISUAL_KINDS = {
  v = 'v',
  V = 'V',
  ['\022'] = '\022',
  s = 'v',
  S = 'V',
  ['\019'] = '\022',
}

local MAX_LINES = 500
local MAX_BYTES = 65536

local M = {}

function M.visual_kind(mode)
  return VISUAL_KINDS[mode]
end

local function positions(use_marks)
  return fn.getpos(use_marks and "'<" or 'v'), fn.getpos(use_marks and "'>" or '.')
end

function M.range(mode, opts)
  if not M.visual_kind(mode) then
    return nil
  end
  local a, z = positions(opts and opts.marks)
  return {
    start = math.min(a[2], z[2]),
    ['end'] = math.max(a[2], z[2]),
    mode = mode,
  }
end

function M.read(buf, mode, opts)
  local kind = M.visual_kind(mode)
  assert(kind, 'No active visual selection')
  local a, z = positions(opts and opts.marks)
  local region = {
    start = math.min(a[2], z[2]),
    ['end'] = math.max(a[2], z[2]),
    mode = mode,
  }
  assert(
    region['end'] - region.start < MAX_LINES
      and api.nvim_buf_get_offset(buf, region['end'])
          - api.nvim_buf_get_offset(buf, region.start - 1)
        <= MAX_BYTES,
    'Selection too large'
  )
  region.text = table.concat(
    fn.getregion(a, z, { type = kind, exclusive = vim.o.selection == 'exclusive' }),
    '\n'
  )
  assert(#region.text <= MAX_BYTES, 'Selection too large')
  return region
end

return M
