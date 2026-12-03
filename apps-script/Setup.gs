/**
 * Owner tools, run from the Sheet's "Exoid" menu. None of these are reachable from the web API.
 */
var BACKUP_KEEP = 30;
var BACKUP_FOLDER_NAME = 'Exoid Smart Quote backups';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Exoid')
    .addItem('1. Set up the sheets', 'menuSetupSheets')
    .addItem('2. Add a user or change a password', 'menuUserDialog')
    .addItem('3. Show user codes', 'menuListUsers')
    .addItem('4. Remove a user', 'menuRemoveUser')
    .addSeparator()
    .addItem('Turn on daily backups', 'menuEnableBackups')
    .addItem('Back up now', 'menuBackupNow')
    .addToUi();
}

function menuSetupSheets() {
  ensureSheets_(true);
  SpreadsheetApp.getUi().alert('Done. The Quotes, QuoteData, Catalog, Config and Log tabs are ready.\n\nNext: Exoid > Add a user or change a password.');
}

function menuUserDialog() {
  var html = HtmlService.createHtmlOutputFromFile('SetupDialog').setWidth(420).setHeight(380);
  SpreadsheetApp.getUi().showModalDialog(html, 'Add a user or change a password');
}

/** Called by the dialog. The password goes straight to a salted hash; it is not stored or logged. */
function setupUser(code, name, password, confirm) {
  if (password !== confirm) throw new Error('The two passwords do not match.');
  ensureSheets_(true);
  var saved = saveUserPassword_(code, name, password);
  return 'Saved user ' + saved + '. You can sign in now.';
}

function menuListUsers() {
  var codes = listUserCodes_();
  SpreadsheetApp.getUi().alert(codes.length ? 'User codes:\n\n' + codes.join('\n') : 'No users yet. Use "Add a user or change a password".');
}
function menuRemoveUser() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Remove a user', 'User code to remove (they are signed out immediately):', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var code = normCode_(r.getResponseText());
  if (listUserCodes_().indexOf(code) < 0) return ui.alert('No such user code.');
  if (listUserCodes_().length === 1) return ui.alert('That is the only user. Add another one first, so you are not locked out.');
  removeUser_(code);
  ui.alert('Removed ' + code + '.');
}

// ---------- backups ----------
function backupFolder_() {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty('backupFolderId');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* folder was deleted: make a new one */ } }
  var folder = DriveApp.createFolder(BACKUP_FOLDER_NAME);
  props.setProperty('backupFolderId', folder.getId());
  return folder;
}
function backupNow_(label) {
  var folder = backupFolder_();
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm');
  var name = 'Exoid Smart Quote backup ' + stamp + (label ? ' (' + label + ')' : '');
  DriveApp.getFileById(ss_().getId()).makeCopy(name, folder);
  var files = [], it = folder.getFiles();
  while (it.hasNext()) { var f = it.next(); if (f.getName().indexOf('Exoid Smart Quote backup ') === 0) files.push(f); }
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(BACKUP_KEEP).forEach(function (f) { f.setTrashed(true); });          // keep the newest BACKUP_KEEP
  return name;
}
function dailyBackup() { backupNow_('daily'); }
function menuBackupNow() { var n = backupNow_('manual'); SpreadsheetApp.getUi().alert('Backed up as:\n' + n + '\n\nIn the Drive folder "' + BACKUP_FOLDER_NAME + '".'); }
function menuEnableBackups() {
  ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'dailyBackup'; }).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(2).create();
  SpreadsheetApp.getUi().alert('Daily backups are on (about 2 AM). The newest ' + BACKUP_KEEP + ' are kept in the Drive folder "' + BACKUP_FOLDER_NAME + '".');
}
