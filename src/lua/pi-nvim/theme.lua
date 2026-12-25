-- Embedded UI only. Keep the user's colorscheme, links and background option intact.
local api = vim.api
local palettes = {
  light = {
    bg = '#fcfcfc',
    fg = '#242424',
    muted = '#858585',
    coral = '#df7062',
    blue = '#2983a8',
    amber = '#c58a26',
    line = '#f4f4f4',
    surface = '#ededed',
    selection = '#d8eaf4',
    search = '#ffe1a6',
    error = '#c44242',
    warning = '#a56910',
    ok = '#328054',
    added = '#dbf3e3',
    removed = '#fbe0dd',
    changed = '#e2f0fa',
  },
  dark = {
    bg = '#16191d',
    fg = '#e6e6e6',
    muted = '#858d98',
    coral = '#f48475',
    blue = '#62b5d8',
    amber = '#f4b349',
    line = '#1f242a',
    surface = '#282e36',
    selection = '#25475c',
    search = '#704e1b',
    error = '#ff8585',
    warning = '#efb652',
    ok = '#7bca96',
    added = '#1e3b30',
    removed = '#48282d',
    changed = '#203748',
  },
}

local saved = {}
local function set(names, attr)
  for name in names:gmatch('%S+') do
    -- Save once, not again on light -> dark. Preserve links rather than resolved colors.
    if not saved[name] then
      saved[name] = api.nvim_get_hl(0, { name = name, link = true, create = false })
    end
    api.nvim_set_hl(0, name, attr)
  end
end

local function apply(p)
  set('Normal NormalNC', { fg = p.fg, bg = p.bg })
  set(
    'Identifier Delimiter @variable @variable.parameter @variable.member @property @punctuation',
    { fg = p.fg }
  )
  set(
    'Comment NonText SpecialKey Conceal LineNr FoldColumn WinSeparator EndOfBuffer',
    { fg = p.muted }
  )
  set(
    'Statement Conditional Repeat Label Operator Keyword Exception PreProc Include Define Macro PreCondit StorageClass Boolean',
    { fg = p.coral }
  )
  set('Directory Function Type Typedef Structure Tag @constructor @module', { fg = p.blue })
  set('Constant String Character Number Float Special SpecialChar', { fg = p.amber })
  -- Some themes define these directly instead of linking to Vim syntax groups.
  set('@keyword @operator @boolean', { fg = p.coral })
  set(
    '@function @function.call @function.method @function.method.call @type @tag',
    { fg = p.blue }
  )
  set('@string @character @number @constant', { fg = p.amber })
  set('@comment', { fg = p.muted })
  set('@lsp.type.variable @lsp.type.parameter @lsp.type.property', { fg = p.fg })
  set(
    '@lsp.type.function @lsp.type.method @lsp.type.type @lsp.type.class @lsp.type.interface @lsp.type.struct @lsp.type.enum @lsp.type.namespace',
    { fg = p.blue }
  )
  set('@lsp.type.enumMember @lsp.type.number @lsp.type.string', { fg = p.amber })
  set('CursorLine CursorColumn ColorColumn', { bg = p.line })
  set('CursorLineNr', { fg = p.blue, bg = p.line, bold = true })
  set('SignColumn MsgArea', { fg = p.fg, bg = p.bg })
  set('NormalFloat Pmenu StatusLine WinBar TabLineSel', { fg = p.fg, bg = p.surface })
  set(
    'StatusLineNC WinBarNC TabLine TabLineFill Folded FloatBorder',
    { fg = p.muted, bg = p.line }
  )
  set('Visual PmenuSel MatchParen', { fg = p.fg, bg = p.selection })
  set('Search IncSearch CurSearch', { fg = p.fg, bg = p.search })
  set('DiagnosticError Error ErrorMsg', { fg = p.error })
  set('DiagnosticWarn WarningMsg', { fg = p.warning })
  set('DiagnosticInfo DiagnosticHint Changed', { fg = p.blue })
  set('DiagnosticOk Added', { fg = p.ok })
  set('Removed', { fg = p.error })
  set('DiffAdd', { bg = p.added })
  set('DiffDelete', { fg = p.error, bg = p.removed })
  set('DiffChange', { bg = p.changed })
  set('DiffText', { bg = p.selection, bold = true })
end

local mode = 'native'
local function restore()
  for name, attr in pairs(saved) do
    api.nvim_set_hl(0, name, attr)
  end
  saved = {}
end

local function refresh()
  if mode == 'native' then
    restore()
  else
    apply(palettes[mode])
  end
end

-- The first UI request can precede init.lua. If the user loads a different
-- colorscheme later, take the next snapshot from that scheme, not our overlay.
local group = api.nvim_create_augroup('PiNvimTheme', { clear = true })
api.nvim_create_autocmd('ColorSchemePre', { group = group, callback = restore })
api.nvim_create_autocmd({ 'VimEnter', 'ColorScheme' }, {
  group = group,
  callback = function()
    if mode ~= 'native' then
      vim.schedule(refresh)
    end
  end,
})
return function(next_mode)
  mode = next_mode
  if vim.v.vim_did_enter == 1 then
    refresh()
  end
end
