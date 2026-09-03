import { Fixtures } from '~test/fixtures.ts';
import { extractPackageFile } from './index.ts';

const sample = Fixtures.get(`sample.html`);
const nothing = Fixtures.get(`nothing.html`);

describe('modules/manager/html/extract', () => {
  it('extractPackageFile', () => {
    expect(extractPackageFile(sample)).toEqual({
      deps: [
        {
          currentValue: '15.6.1',
          datasource: 'cdnjs',
          depName: 'prop-types',
          packageName: 'prop-types/prop-types.min.js',
          replaceString:
            '<script type="text/javascript"\n            src="https://cdnjs.cloudflare.com/ajax/libs/prop-types/15.6.1/prop-types.min.js">',
        },
        {
          currentValue: '16.3.2',
          datasource: 'cdnjs',
          depName: 'react',
          packageName: 'react/umd/react.production.min.js',
          replaceString:
            '<script type="text/javascript"\n            src="https://cdnjs.cloudflare.com/ajax/libs/react/16.3.2/umd/react.production.min.js">',
        },
        {
          currentValue: '16.3.2',
          datasource: 'cdnjs',
          depName: 'react-dom',
          packageName: 'react-dom/umd/react-dom.production.min.js',
          replaceString:
            '<script type="text/javascript"\n            src="https://cdnjs.cloudflare.com/ajax/libs/react-dom/16.3.2/umd/react-dom.production.min.js">',
        },
        {
          currentValue: '6.26.0',
          datasource: 'unpkg',
          depName: 'babel-standalone',
          packageName: 'babel-standalone',
          replaceString:
            '<script type="application/javascript" src="https://unpkg.com/babel-standalone@6.26.0/babel.js">',
        },
        {
          currentValue: '2.2.1',
          datasource: 'cdnjs',
          depName: 'react-transition-group',
          packageName: 'react-transition-group/react-transition-group.min.js',
          replaceString:
            '<script type="text/javascript"\n            src="https://cdnjs.cloudflare.com/ajax/libs/react-transition-group/2.2.1/react-transition-group.min.js">',
        },
        {
          currentValue: '1.14.3',
          datasource: 'cdnjs',
          depName: 'popper.js',
          packageName: 'popper.js/umd/popper.min.js',
          replaceString:
            '<script type="text/javascript"\n            src="https://cdnjs.cloudflare.com/ajax/libs/popper.js/1.14.3/umd/popper.min.js">',
        },
        {
          currentValue: '0.10.4',
          datasource: 'cdnjs',
          depName: 'react-popper',
          packageName: 'react-popper/umd/react-popper.min.js',
          replaceString:
            '<script type="text/javascript"\n            src="https://cdnjs.cloudflare.com/ajax/libs/react-popper/0.10.4/umd/react-popper.min.js">',
        },
        {
          currentValue: '7.1.0',
          datasource: 'cdnjs',
          depName: 'reactstrap',
          packageName: 'reactstrap/reactstrap.min.js',
          replaceString:
            '<script src="https://cdnjs.cloudflare.com/ajax/libs/reactstrap/7.1.0/reactstrap.min.js">',
        },
        {
          currentValue: '4.3.1',
          datasource: 'cdnjs',
          depName: 'react-router',
          packageName: 'react-router/react-router.min.js',
          replaceString:
            '<script src=" https://cdnjs.cloudflare.com/ajax/libs/react-router/4.3.1/react-router.min.js">',
        },
        {
          currentValue: '4.0.6',
          datasource: 'cdnjs',
          depName: 'react-markdown',
          packageName: 'react-markdown/react-markdown.js',
          replaceString:
            '<script src="https://cdnjs.cloudflare.com/ajax/libs/react-markdown/4.0.6/react-markdown.js">',
        },
        {
          currentValue: '4.3.1',
          datasource: 'unpkg',
          depName: 'react-router-dom',
          packageName: 'react-router-dom',
          replaceString:
            '<script src="https://unpkg.com/react-router-dom@4.3.1/umd/react-router-dom.min.js">',
        },
        {
          currentDigest: 'sha256-mpnrJ5DpEZZkwkE1ZgkEQQJW/46CSEh/STrZKOB/qoM=',
          currentValue: '0.18.0',
          datasource: 'cdnjs',
          depName: 'axios',
          packageName: 'axios/axios.min.js',
          replaceString:
            '<script src="https://cdnjs.cloudflare.com/ajax/libs/axios/0.18.0/axios.min.js"\n            integrity="sha256-mpnrJ5DpEZZkwkE1ZgkEQQJW/46CSEh/STrZKOB/qoM=" crossorigin="anonymous">',
        },
      ],
    });
  });

  it('extracts unpkg dependencies', () => {
    const content = `
      <script src="https://unpkg.com/babel-standalone@6.26.0/babel.js"></script>
      <script src="https://unpkg.com/@popperjs/core@2.11.8/dist/umd/popper.min.js"></script>
      <link href="https://unpkg.com/react@18.3.1/umd/react.production.min.js" />
    `;

    expect(extractPackageFile(content)).toEqual({
      deps: [
        {
          datasource: 'unpkg',
          depName: 'babel-standalone',
          packageName: 'babel-standalone',
          currentValue: '6.26.0',
          replaceString:
            '<script src="https://unpkg.com/babel-standalone@6.26.0/babel.js">',
        },
        {
          datasource: 'unpkg',
          depName: '@popperjs/core',
          packageName: '@popperjs/core',
          currentValue: '2.11.8',
          replaceString:
            '<script src="https://unpkg.com/@popperjs/core@2.11.8/dist/umd/popper.min.js">',
        },
        {
          datasource: 'unpkg',
          depName: 'react',
          packageName: 'react',
          currentValue: '18.3.1',
          replaceString:
            '<link href="https://unpkg.com/react@18.3.1/umd/react.production.min.js" />',
        },
      ],
    });
  });

  it('returns null', () => {
    expect(extractPackageFile(nothing)).toBeNull();
  });

  it('returns null when all tags are unsupported', () => {
    const content = `
      <script src="js/main.js"></script>
      <link href="https://unpkg.com/bootstrap/dist/css/bootstrap.min.css" />
    `;

    expect(extractPackageFile(content)).toBeNull();
  });
});
