import { codeBlock } from 'common-tags';
import * as sbtUpdater from './index.ts';

describe('modules/manager/sbt/update', () => {
  describe('.bumpPackageVersion()', () => {
    const content =
      'name := "test"\n' +
      'organization := "test-org"\n' +
      'version := "0.0.2"\n';

    it('increments', () => {
      const { bumpedContent } = sbtUpdater.bumpPackageVersion(
        content,
        '0.0.2',
        'patch',
      );

      expect(bumpedContent).toEqual(content.replace('0.0.2', '0.0.3'));
      expect(bumpedContent).not.toEqual(content);
    });

    it('no ops', () => {
      const { bumpedContent } = sbtUpdater.bumpPackageVersion(
        content,
        '0.0.1',
        'patch',
      );

      expect(bumpedContent).toEqual(content);
    });

    it('updates', () => {
      const { bumpedContent } = sbtUpdater.bumpPackageVersion(
        content,
        '0.0.1',
        'minor',
      );
      expect(bumpedContent).toEqual(content.replace('0.0.2', '0.1.0'));
      expect(bumpedContent).not.toEqual(content);
    });

    it('returns content if bumping errors', () => {
      const { bumpedContent } = sbtUpdater.bumpPackageVersion(
        content,
        '0.0.2',
        true as any,
      );

      expect(bumpedContent).toEqual(content);
    });
  });

  describe('.updateDependency()', () => {
    it('should update version in simple case', () => {
      const simpleContent = codeBlock`libraryDependencies += "org.example" %% "foo" % "1.0.0"`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
        },
      });

      expect(res).toEqual(
        codeBlock`libraryDependencies += "org.example" %% "foo" % "1.0.1"`,
      );
    });

    it('should update version when scope is present', () => {
      const simpleContent = codeBlock`libraryDependencies += "org.example" %% "foo" % "1.0.0" % Test`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
        },
      });

      expect(res).toEqual(
        codeBlock`libraryDependencies += "org.example" %% "foo" % "1.0.1" % Test`,
      );
    });

    it('should update version when classifier is present', () => {
      const simpleContent = codeBlock`libraryDependencies += ("org.example" %% "foo" % "1.0.0" classifier "sources") % Test`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
        },
      });

      expect(res).toEqual(
        codeBlock`libraryDependencies += ("org.example" %% "foo" % "1.0.1" classifier "sources") % Test`,
      );
    });

    it('should update version in sbt plugins', () => {
      const simpleContent = codeBlock`addSbtPlugin("org.example" % "foo" % "1.0.0")`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
        },
      });

      expect(res).toEqual(
        codeBlock`addSbtPlugin("org.example" % "foo" % "1.0.1")`,
      );
    });

    it('should update Scala version', () => {
      const simpleContent = codeBlock`scalaVersion := "2.13.17"`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'scala',
          packageName: 'org.scala-lang:scala-library',
          currentValue: '2.13.17',
          newValue: '2.13.18',
        },
      });

      expect(res).toEqual(codeBlock`scalaVersion := "2.13.18"`);
    });

    it('should update Scala version with a shared variable', () => {
      const simpleContent = codeBlock`
      val TheScalaVersion = "2.13.17"
      scalaVersion := TheScalaVersion
      `;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'scala',
          packageName: 'org.scala-lang:scala-library',
          currentValue: '2.13.17',
          newValue: '2.13.18',
          sharedVariableName: 'TheScalaVersion',
        },
      });

      expect(res).toEqual(codeBlock`
        val TheScalaVersion = "2.13.18"
        scalaVersion := TheScalaVersion
        `);
    });

    it('should update version outside of libraryDependencies as well', () => {
      const simpleContent = codeBlock`dependencyOverrides += "org.example" %% "foo" % "1.0.0" % Test`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
        },
      });

      expect(res).toEqual(
        codeBlock`dependencyOverrides += "org.example" %% "foo" % "1.0.1" % Test`,
      );
    });

    it('should update version in a sequence', () => {
      const simpleContent = codeBlock`
      libraryDependencies ++= Seq(
        "org.example" %% "foo" % "1.0.0",
        "org.example" %% "bar" % "1.0.0",
      )
      `;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
        },
      });

      expect(res).toEqual(
        codeBlock`
        libraryDependencies ++= Seq(
          "org.example" %% "foo" % "1.0.1",
          "org.example" %% "bar" % "1.0.0",
        )`,
      );
    });

    it('should update version with shared variable', () => {
      const simpleContent = codeBlock`
      val someVersion = "1.0.0"
      libraryDependencies += "org.example" %% "foo" % someVersion
      `;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
          sharedVariableName: 'someVersion',
        },
      });

      expect(res).toEqual(
        codeBlock`
        val someVersion = "1.0.1"
        libraryDependencies += "org.example" %% "foo" % someVersion
        `,
      );
    });

    it('should update version with typed shared variable', () => {
      const simpleContent = codeBlock`
      val someVersion: String = "1.0.0"
      libraryDependencies += "org.example" %% "foo" % someVersion
      `;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
          sharedVariableName: 'someVersion',
        },
      });

      expect(res).toEqual(
        codeBlock`
        val someVersion: String = "1.0.1"
        libraryDependencies += "org.example" %% "foo" % someVersion
        `,
      );
    });

    it('should update version in case of Java library (single %)', () => {
      const simpleContent = codeBlock`libraryDependencies += "org.example" % "foo" % "1.0.0"`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
        },
      });

      expect(res).toEqual(
        codeBlock`libraryDependencies += "org.example" % "foo" % "1.0.1"`,
      );
    });

    it('should update version in case of cross dependency (triple %)', () => {
      const simpleContent = codeBlock`libraryDependencies += "org.example" %%% "foo" % "1.0.0"`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
        },
      });

      expect(res).toEqual(
        codeBlock`libraryDependencies += "org.example" %%% "foo" % "1.0.1"`,
      );
    });

    it('should update version if there are comments on the line', () => {
      const simpleContent = codeBlock`libraryDependencies += "org.example" %% "foo" % "1.0.0" // some comment`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
        },
      });

      expect(res).toEqual(
        codeBlock`libraryDependencies += "org.example" %% "foo" % "1.0.1" // some comment`,
      );
    });

    it('should update version if duplicated', () => {
      const simpleContent = codeBlock`
      libraryDependencies += "org.example" %% "foo" % "1.0.0",
      libraryDependencies += "org.example" %% "foo" % "1.0.0"
      `;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          packageName: 'org.example:foo_2.13',
          currentValue: '1.0.0',
          newValue: '1.0.1',
        },
      });

      expect(res).toEqual(
        codeBlock`
        libraryDependencies += "org.example" %% "foo" % "1.0.1",
        libraryDependencies += "org.example" %% "foo" % "1.0.1"
        `,
      );
    });

    it('should do replacement with new value', () => {
      const simpleContent = codeBlock`libraryDependencies += "org.scalatestplus" %% "mockito-3-12" % "3.2.10.0"`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          updateType: 'replacement',
          depName: 'org.scalatestplus:mockito-3-12',
          packageName: 'org.scalatestplus:mockito-3-12_2.13',
          currentValue: '3.2.10.0',
          newName: 'org.scalatestplus.new:mockito-4-11',
          newValue: '3.3.0.0',
        },
      });

      expect(res).toEqual(
        codeBlock`libraryDependencies += "org.scalatestplus.new" %% "mockito-4-11" % "3.3.0.0"`,
      );
    });

    it('should do replacement without a new value', () => {
      const simpleContent = codeBlock`libraryDependencies += "org.scalatestplus" %% "mockito-3-12" % "3.2.10.0"`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          updateType: 'replacement',
          depName: 'org.scalatestplus:mockito-3-12',
          packageName: 'org.scalatestplus:mockito-3-12_2.13',
          currentValue: '3.2.10.0',
          newName: 'org.scalatestplus.new:mockito-4-11',
        },
      });

      expect(res).toEqual(
        codeBlock`libraryDependencies += "org.scalatestplus.new" %% "mockito-4-11" % "3.2.10.0"`,
      );
    });

    it('should do replacement for Java library as well (single %)', () => {
      const simpleContent = codeBlock`libraryDependencies += "com.fasterxml.jackson" % "jackson-bom" % "2.20.0"`;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          updateType: 'replacement',
          depName: 'com.fasterxml.jackson:jackson-bom',
          packageName: 'com.fasterxml.jackson:jackson-bom_2.13',
          currentValue: '2.20.0',
          newName: 'tools.jackson:jackson-bom-new',
          newValue: '3.0.0',
        },
      });

      expect(res).toEqual(
        codeBlock`libraryDependencies += "tools.jackson" % "jackson-bom-new" % "3.0.0"`,
      );
    });

    it('should do replacement with version as shared variable', () => {
      const simpleContent = codeBlock`
      val someVersion = "3.2.10.0"
      libraryDependencies += "org.scalatestplus" %% "mockito-3-12" % someVersion
      `;

      const res = sbtUpdater.updateDependency({
        fileContent: simpleContent,
        packageFile: 'build.sbt',
        upgrade: {
          updateType: 'replacement',
          depName: 'org.scalatestplus:mockito-3-12',
          packageName: 'org.scalatestplus:mockito-3-12_2.13',
          currentValue: '3.2.10.0',
          newName: 'org.scalatestplus.new:mockito-4-11',
          newValue: '3.3.0.0',
          sharedVariableName: 'someVersion',
        },
      });

      expect(res).toEqual(
        codeBlock`
      val someVersion = "3.3.0.0"
      libraryDependencies += "org.scalatestplus.new" %% "mockito-4-11" % someVersion
      `,
      );
    });

    it('should update dotted shared variable defined in an object', () => {
      const fileContent = codeBlock`
        val versions = new {
          scala = "2.12.10"
          example = "0.0.8"
        }
        scalaVersion := versions.scala
        libraryDependencies += "org.example" % "foo" % versions.example
      `;

      let res = sbtUpdater.updateDependency({
        fileContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          currentValue: '0.0.8',
          newValue: '0.0.9',
          sharedVariableName: 'versions.example',
        },
      });
      res = sbtUpdater.updateDependency({
        fileContent: res!,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'scala',
          currentValue: '2.12.10',
          newValue: '2.12.20',
          sharedVariableName: 'versions.scala',
        },
      });

      expect(res).toEqual(codeBlock`
        val versions = new {
          scala = "2.12.20"
          example = "0.0.9"
        }
        scalaVersion := versions.scala
        libraryDependencies += "org.example" % "foo" % versions.example
      `);
    });

    it('should escape regex characters in currentValue', () => {
      const fileContent = codeBlock`
        val someVersion = "1.0.0"
        val otherVersion = "1x0x0"
      `;
      const res = sbtUpdater.updateDependency({
        fileContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          currentValue: '1.0.0',
          newValue: '1.0.1',
          sharedVariableName: 'otherVersion',
        },
      });
      expect(res).toEqual(fileContent);
    });

    it('should not mix a top-level variable with a same-named object field', () => {
      const fileContent = codeBlock`
        val example = "0.0.8"
        val versions = new {
          example = "0.0.8"
        }
        val other = new {
          example = "0.0.8"
        }
        libraryDependencies += "org.example" % "foo" % example
        libraryDependencies += "org.example" % "bar" % versions.example
      `;

      const dotted = sbtUpdater.updateDependency({
        fileContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:bar',
          currentValue: '0.0.8',
          newValue: '0.0.9',
          sharedVariableName: 'versions.example',
        },
      });
      expect(dotted).toEqual(codeBlock`
        val example = "0.0.8"
        val versions = new {
          example = "0.0.9"
        }
        val other = new {
          example = "0.0.8"
        }
        libraryDependencies += "org.example" % "foo" % example
        libraryDependencies += "org.example" % "bar" % versions.example
      `);

      const topLevel = sbtUpdater.updateDependency({
        fileContent,
        packageFile: 'build.sbt',
        upgrade: {
          depName: 'org.example:foo',
          currentValue: '0.0.8',
          newValue: '0.0.9',
          sharedVariableName: 'example',
        },
      });
      expect(topLevel).toEqual(codeBlock`
        val example = "0.0.9"
        val versions = new {
          example = "0.0.8"
        }
        val other = new {
          example = "0.0.8"
        }
        libraryDependencies += "org.example" % "foo" % example
        libraryDependencies += "org.example" % "bar" % versions.example
      `);
    });
  });
});
