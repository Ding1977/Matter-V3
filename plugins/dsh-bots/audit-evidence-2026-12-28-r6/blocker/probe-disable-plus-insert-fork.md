# fork row browser probe (r6-fork2: official row disabled + inserted renamed fork row @matter/ui-sidebar-two-column)
dump-config excerpt:
608:- id: ui-sidebar
609:  name: '@deepseek-ai/dsh-client-ui-sidebar'
610-  disabled: !!js process.env.DSH_BOTS_SIDEBAR_SHELL !== 'official'
611-# == @deepseek-ai/dsh-web-app
612:- id: ui-sidebar-right
613:  name: '@deepseek-ai/dsh-client-ui-sidebar-right'
614-- id: office-kit
615-  name: '@deepseek-ai/dsh-office-kit'
1421:- id: ui-sidebar-two-column
1422-  name: file:///tmp/r6-fork2/home/profiles/forkp/fork/lib/index.js
1423-  disabled: !!js process.env.DSH_BOTS_SIDEBAR_SHELL === 'official'
browser: forkRoot true, sidebarRoot false, slotErrors 0, logs []
