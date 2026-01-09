import Table, { Cell } from 'cli-table3';
import logUpdate from 'log-update';

export class TableManager {
  private headers: string[];

  constructor(headers: string[]) {
    this.headers = headers;
  }

  public update(rows: Cell[][]) {
    const table = new Table({
      head: this.headers,
      style: { head: ['cyan'], border: ['gray'] },
    });

    rows.forEach((row) => table.push(row));
    logUpdate(table.toString());
  }
}
