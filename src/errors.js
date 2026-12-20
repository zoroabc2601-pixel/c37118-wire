export class C37118Error extends Error {
  constructor(message, code = 'C37118_ERROR') {
    super(message);
    this.name = 'C37118Error';
    this.code = code;
  }
}
